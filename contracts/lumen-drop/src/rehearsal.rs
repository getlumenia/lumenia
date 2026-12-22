//! The upgrade rehearsal against a network's live escrow (SOW 3 D2). Opt-in, like the other test
//! that runs a built wasm: `rehearsal/run.sh testnet|mainnet` writes the inputs and runs it.
//!
//! The inputs: the escrow's state as the network holds it today (apps/sponsor `escrow-snapshot`:
//! the instance with the proposal that may wait in it, its live code, every link record found, the
//! USDC balances involved) and the wasm that is to be installed. On that state the test walks what
//! comes next, in the order it will happen:
//!
//!   the proposal that waits, or one made here  --its notice runs out, install-->  the next version
//!   --the owner's first limits-->  every link still open goes home  -->  a new link, there and back
//!
//! and checks that every record, the owner and the pause flag read back unchanged after the install,
//! that an early install is refused, that the escrow itself refuses a link over the limit, and that
//! every open link goes home to the sender it stores, with nobody's signature, moving the escrow's
//! USDC by exactly that amount. Solvency is checked throughout: the escrow holds at least what its
//! open records owe.
//!
//! What it does not prove: the host is this soroban-sdk's, at its protocol, not the network's
//! (the snapshot records the network's); the ledger sequence stands still while time moves, so no
//! entry's TTL runs out inside the test; a group link's per-payout flags are not collected, and no
//! claim is replayed (a claim needs the link's secret key).

// Like test.rs: the strict lints gate the CONTRACT code; a panicking test is a failing test.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::arithmetic_side_effects, clippy::panic)]
extern crate std;

use crate::{Error, Limits as EscrowLimits, LumenDropClient};
use std::boxed::Box;
use std::string::{String, ToString};
use std::vec::Vec;
use std::{format, panic, println};
use soroban_sdk::testutils::{EnvTestConfig, Ledger as _};
use soroban_sdk::xdr::{ContractExecutable, LedgerEntry, LedgerEntryData, LedgerKey, Limits, ReadXdr, ScAddress, ScVal};
use soroban_sdk::{token, Address, Bytes, BytesN, Env};

/// The seven-day notice, as the contract has it.
const DELAY: u64 = 7 * 24 * 60 * 60;
/// The first limits the owner sets once 0.4.0 runs (`ops/mainnet-owner.sh next`): 5 USDC for one
/// link and 50 USDC in the whole escrow, in the token's seven decimals.
const FIRST_LIMITS: EscrowLimits = EscrowLimits { per_link: 50_000_000, total: 500_000_000 };

struct Snapshot {
    network: String,
    protocol: u32,
    sequence: u32,
    timestamp: u64,
    network_id: [u8; 32],
    base_reserve: u32,
    min_persistent_ttl: u32,
    min_temp_ttl: u32,
    max_entry_ttl: u32,
    escrow: String,
    token: String,
    /// (kind, link id, state as the collector read it)
    links: Vec<(String, [u8; 32], String)>,
    entries: Vec<(LedgerKey, LedgerEntry, Option<u32>)>,
}

fn unhex(s: &str) -> Vec<u8> {
    assert!(s.len().is_multiple_of(2), "odd hex length");
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex")).collect()
}

/// The collector's file (apps/sponsor/src/lib/escrow-snapshot.ts has the format).
fn read_snapshot(path: &str) -> Snapshot {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("read {path}: {e}"));
    let mut lines = text.lines();
    assert_eq!(lines.next(), Some("lumendrop-escrow-snapshot 1"), "not a v1 escrow snapshot");
    let mut s = Snapshot {
        network: String::new(),
        protocol: 0,
        sequence: 0,
        timestamp: 0,
        network_id: [0; 32],
        base_reserve: 0,
        min_persistent_ttl: 0,
        min_temp_ttl: 0,
        max_entry_ttl: 0,
        escrow: String::new(),
        token: String::new(),
        links: Vec::new(),
        entries: Vec::new(),
    };
    for line in lines {
        let f: Vec<&str> = line.split_whitespace().collect();
        match f.as_slice() {
            ["network", n] => s.network = n.to_string(),
            ["network_id", h] => s.network_id = unhex(h).try_into().expect("32-byte network id"),
            ["protocol", n] => s.protocol = n.parse().unwrap(),
            ["sequence", n] => s.sequence = n.parse().unwrap(),
            ["timestamp", n] => s.timestamp = n.parse().unwrap(),
            ["base_reserve", n] => s.base_reserve = n.parse().unwrap(),
            ["min_persistent_ttl", n] => s.min_persistent_ttl = n.parse().unwrap(),
            ["min_temp_ttl", n] => s.min_temp_ttl = n.parse().unwrap(),
            ["max_entry_ttl", n] => s.max_entry_ttl = n.parse().unwrap(),
            ["escrow", c] => s.escrow = c.to_string(),
            ["token", c] => s.token = c.to_string(),
            ["link", kind, id, state] => s.links.push((kind.to_string(), unhex(id).try_into().expect("32-byte link"), state.to_string())),
            ["entry", live, key, entry] => s.entries.push((
                LedgerKey::from_xdr(unhex(key), Limits::none()).expect("a LedgerKey"),
                LedgerEntry::from_xdr(unhex(entry), Limits::none()).expect("a LedgerEntry"),
                if *live == "-" { None } else { Some(live.parse().unwrap()) },
            )),
            [] => {}
            other => panic!("unexpected snapshot line: {other:?}"),
        }
    }
    assert!(!s.escrow.is_empty() && !s.token.is_empty() && !s.entries.is_empty(), "an incomplete snapshot");
    s
}

/// A link as the escrow reads it: who it goes home to, what is left, when it expires, whether it is open.
#[derive(Clone, Debug, PartialEq)]
struct Rec {
    kind: String,
    id: [u8; 32],
    sender: Address,
    left: i128,
    expiry: u64,
    open: bool,
}

fn read_rec(env: &Env, c: &LumenDropClient, kind: &str, id: &[u8; 32]) -> Option<Rec> {
    let link = BytesN::from_array(env, id);
    if kind == "drop" {
        c.get_drop(&link).map(|d| Rec { kind: kind.into(), id: *id, sender: d.sender, left: if d.claimed { 0 } else { d.amount }, expiry: d.expiry, open: !d.claimed && d.amount > 0 })
    } else {
        c.get_pool(&link).map(|p| Rec { kind: kind.into(), id: *id, sender: p.sender, left: p.remaining, expiry: p.expiry, open: p.remaining > 0 })
    }
}

fn executable(env: &Env, escrow: &Address) -> [u8; 32] {
    let want = ScAddress::from(escrow);
    for (key, (entry, _)) in &env.to_ledger_snapshot().ledger_entries {
        let LedgerKey::ContractData(k) = &**key else { continue };
        if k.contract != want || k.key != ScVal::LedgerKeyContractInstance {
            continue;
        }
        let LedgerEntryData::ContractData(d) = &entry.data else { continue };
        if let ScVal::ContractInstance(i) = &d.val {
            if let ContractExecutable::Wasm(h) = &i.executable {
                return h.0;
            }
        }
    }
    panic!("the escrow has no wasm instance in the test ledger");
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[test]
#[ignore = "needs the snapshot and a wasm: `contracts/lumen-drop/rehearsal/run.sh testnet|mainnet`"]
fn upgrade_rehearsal_on_the_live_escrow() {
    let path = |var: &str| std::env::var(var).unwrap_or_else(|_| panic!("{var} is not set: run rehearsal/run.sh"));
    let snap = read_snapshot(&path("LUMENDROP_SNAPSHOT"));
    let wasm_next = std::fs::read(path("LUMENDROP_WASM_TO")).expect("the wasm that is to be installed");

    // The network's state, under this SDK's host (see the module comment for what that leaves out).
    let mut ls = Env::default().to_ledger_snapshot();
    ls.sequence_number = snap.sequence;
    ls.timestamp = snap.timestamp;
    ls.network_id = snap.network_id;
    ls.base_reserve = snap.base_reserve;
    ls.min_persistent_entry_ttl = snap.min_persistent_ttl;
    ls.min_temp_entry_ttl = snap.min_temp_ttl;
    ls.max_entry_ttl = snap.max_entry_ttl;
    ls.ledger_entries = snap.entries.iter().map(|(k, e, live)| (Box::new(k.clone()), (Box::new(e.clone()), *live))).collect();
    let host_protocol = ls.protocol_version;
    let mut env = Env::from_ledger_snapshot(ls);
    // A written test snapshot would embed live network state and the wasm, and churn on every run.
    env.set_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.mock_all_auths();
    env.cost_estimate().budget().reset_unlimited();

    let escrow = Address::from_str(&env, &snap.escrow);
    let usdc = token::Client::new(&env, &Address::from_str(&env, &snap.token));
    let c = LumenDropClient::new(&env, &escrow);
    let live = executable(&env, &escrow);
    println!(
        "rehearsal on {} at ledger {} (network protocol {}, host protocol {}): escrow {}, live code {}",
        snap.network,
        snap.sequence,
        snap.protocol,
        host_protocol,
        snap.escrow,
        hex(&live)
    );

    let read_all = |c: &LumenDropClient| -> Vec<Option<Rec>> { snap.links.iter().map(|(k, id, _)| read_rec(&env, c, k, id)).collect() };
    let owed = |recs: &[Option<Rec>]| -> i128 { recs.iter().flatten().filter(|r| r.open).map(|r| r.left).sum() };

    // 0. What the live code says, checked against what the collector read.
    let before = read_all(&c);
    for ((kind, id, state), rec) in snap.links.iter().zip(&before) {
        let read_state = match rec {
            None => "missing",
            Some(r) if r.open => "open",
            Some(_) => "settled",
        };
        assert_eq!(read_state, state, "{kind} {} reads {read_state} here, {state} on the network", hex(id));
    }
    let owner = c.get_owner().expect("the live escrow has an owner");
    let paused = c.paused();
    let held = usdc.balance(&escrow);
    let open_before = owed(&before);
    println!("  {} records ({} open, owing {} stroops); the escrow holds {} stroops; paused {}", before.len(), before.iter().flatten().filter(|r| r.open).count(), open_before, held, paused);
    assert!(held >= open_before, "insolvent before any upgrade: holds {held}, owes {open_before}");

    // 1. The install, after its notice: of the proposal that waits on the network, or of one made here.
    //    Not uploaded again where it runs already: the test host's fee meter overflows on that.
    let code = Bytes::from_slice(&env, &wasm_next);
    let h_next = env.crypto().sha256(&code).to_bytes();
    let next = hex(&h_next.to_array());
    if live == h_next.to_array() {
        println!("  the escrow runs this version already ({next}): nothing to install");
    } else {
        assert_eq!(env.deployer().upload_contract_wasm(code), h_next, "the code goes onto the ledger under its own hash");
        let waiting = c.pending_upgrade();
        if waiting.is_none() {
            c.propose_upgrade(&h_next, &owner);
        }
        let p = c.pending_upgrade().expect("a proposal reads back");
        println!(
            "  {} {}, proposed at {}, installable from {}",
            if waiting.is_some() { "waiting on the network:" } else { "proposed here:" },
            hex(&p.wasm_hash.to_array()),
            p.proposed_at,
            p.not_before
        );
        assert_eq!(p.wasm_hash, h_next, "the proposal names another code than the wasm given: pass the file that was proposed (WASM=... run.sh)");
        assert_eq!(p.not_before, p.proposed_at + DELAY, "the notice is seven days");
        if env.ledger().timestamp() < p.not_before {
            env.ledger().set_timestamp(p.not_before - 1);
            assert_eq!(c.try_upgrade(&h_next, &owner), Err(Ok(soroban_sdk::Error::from_contract_error(Error::UpgradeTooEarly as u32))), "one second early is refused");
            env.ledger().set_timestamp(p.not_before);
            println!("  refused one second before its notice ends (#15)");
        }
        c.upgrade(&h_next, &owner);
        assert_eq!(executable(&env, &escrow), h_next.to_array(), "the next version is installed");
        assert_eq!(c.pending_upgrade().map(|p| p.not_before), None, "nothing is pending after an install");
        println!("  installed: {next}; nothing is pending any more");
    }
    let after = read_all(&c);
    assert_eq!(after, before, "every record reads the same under the next version");
    assert_eq!((c.get_owner(), c.paused(), usdc.balance(&escrow)), (Some(owner.clone()), paused, held));
    println!("  every record, the owner, the pause flag and the balance are unchanged");

    // 2. The limits: the first ones, in force at once, or those the escrow has.
    let had = c.limits();
    if had.is_none() {
        c.lower_limits(&FIRST_LIMITS.per_link, &FIRST_LIMITS.total, &owner);
        assert_eq!(c.limits(), Some(FIRST_LIMITS), "the first limits are in force");
    }
    let limits = c.limits().expect("limits");
    let hour = env.ledger().timestamp() + 60 * 60;
    let fresh = BytesN::from_array(&env, &[0xA5; 32]);
    // Refused before the token is asked for anything, so the owner account needs no USDC for it.
    assert_eq!(c.try_deposit(&owner, &fresh, &(limits.per_link + 1), &hour), Err(Ok(Error::OverLinkLimit)), "a link one unit over the limit");
    println!(
        "  limits {}: {} per link, {} in the escrow; a link of {} is refused by the contract (#17)",
        if had.is_some() { "in force on the network" } else { "set at once" },
        limits.per_link,
        limits.total,
        limits.per_link + 1
    );

    // 3. Every link still open goes home, with nobody's signature, once it has expired.
    let latest = after.iter().flatten().filter(|r| r.open).map(|r| r.expiry).max().unwrap_or(0);
    env.ledger().set_timestamp(env.ledger().timestamp().max(latest));
    env.set_auths(&[]);
    let (mut returned, mut blocked, mut moved) = (0u32, 0u32, 0i128);
    let mut paid: Option<Address> = None;
    for r in after.iter().flatten().filter(|r| r.open) {
        let link = BytesN::from_array(&env, &r.id);
        let (escrow_was, sender_was) = (usdc.balance(&escrow), usdc.try_balance(&r.sender).ok().and_then(|x| x.ok()));
        let outcome = if r.kind == "drop" { c.try_return_drop(&link).map(|_| ()) } else { c.try_return_pool(&link).map(|_| ()) };
        match (outcome, sender_was) {
            (Ok(()), _) => {
                returned += 1;
                moved += r.left;
                assert_eq!(usdc.balance(&escrow), escrow_was - r.left, "the escrow pays exactly what the link held");
                assert_eq!(usdc.balance(&r.sender), sender_was.unwrap_or(0) + r.left, "the stored sender receives it");
                let now = read_rec(&env, &c, &r.kind, &r.id).expect("the record stays");
                assert!(!now.open, "a returned link is closed");
                paid = Some(r.sender.clone());
                println!("  returned {} {}..: {} stroops to its sender", r.kind, &hex(&r.id)[..12], r.left);
            }
            (Err(_), None) => {
                // The sender's account or USDC trustline is gone (merged, or the trustline removed):
                // nobody can pay it, and the money stays. The sweep retries, then parks the row.
                blocked += 1;
                assert_eq!(usdc.balance(&escrow), escrow_was, "a refused return moves nothing");
                println!("  BLOCKED {} {}..: {} stroops stay; its sender can no longer hold USDC (account or trustline gone)", r.kind, &hex(&r.id)[..12], r.left);
            }
            (Err(e), Some(_)) => panic!("{} {}: the sender can hold USDC, yet the return was refused: {e:?}", r.kind, hex(&r.id)),
        }
    }
    let left = usdc.balance(&escrow);
    assert_eq!(left, held - moved, "the escrow moved by exactly what was returned");
    assert!(left >= owed(&read_all(&c)), "solvent after the returns");
    println!("  {returned} returned, {blocked} blocked; {moved} stroops went home; the escrow holds {left}");

    // 4. A link made after all that, by a sender the escrow just paid: within the limits it goes in,
    //    and seven days later it comes home the same way.
    let Some(sender) = paid else {
        println!("  no sender was paid here, so no new link is tried");
        return;
    };
    let had_before = usdc.balance(&sender);
    let amount = had_before.min(limits.per_link).min(limits.total - left);
    let expiry = env.ledger().timestamp() + DELAY;
    env.mock_all_auths();
    c.deposit(&sender, &fresh, &amount, &expiry);
    assert_eq!((usdc.balance(&escrow), usdc.balance(&sender)), (left + amount, had_before - amount), "a link within the limits goes in");
    env.set_auths(&[]);
    env.ledger().set_timestamp(expiry - 1);
    assert_eq!(c.try_return_drop(&fresh), Err(Ok(Error::NotExpired)), "nobody can return it early");
    env.ledger().set_timestamp(expiry);
    c.return_drop(&fresh);
    assert_eq!((usdc.balance(&escrow), usdc.balance(&sender)), (left, had_before), "and it comes home in full");
    println!("  a new link of {amount} within the limits went in, stayed its seven days and came home with no signature");
}

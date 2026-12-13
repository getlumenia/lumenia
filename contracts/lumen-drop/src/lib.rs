#![no_std]
//! # Lumenia LumenDrop - v2 Soroban escrow (late-bound payout + in-contract anti-drain)
//!
//! The v2 primitive that fuses the best of the Monad sibling (Damla) with Lumenia's own
//! strengths (see docs/V2_SOROBAN_ESCROW.md):
//!
//!   * **Late-bound payout.** A drop is keyed by the link's ephemeral Ed25519 *public key*
//!     (the secret private key lives only in the URL `#fragment`). The recipient picks the
//!     `payout` address AT CLAIM TIME; the link key signs it; the contract releases the USDC
//!     to exactly that address. There is NO pre-created recipient account, NO reserve to lock,
//!     and NO throwaway-account fragmentation - so the whole v1 sweep/consolidation machinery
//!     simply never exists here.
//!   * **In-contract anti-drain (no trusted relayer).** ANYONE (a gas-paying relayer) may submit the
//!     claim tx, but the funds can ONLY reach the payout the link key signed. The relayer can
//!     never steal or redirect a single stroop - enforced in auditable bytecode, not by an
//!     off-chain validator. The signature is bound to this contract + network (anti-replay).
//!   * **USDC, not a volatile native token.** The escrow holds a single pinned SAC token
//!     (USDC's Stellar Asset Contract), set at deploy time.
//!   * **Group drops.** One link, `slots` equal shares, first N distinct payouts each claim one
//!     - walletless + gasless, for tips/giveaways/splits. Leftover reclaimable after expiry.
//!   * **Timelocked upgrades.** New bytecode must be proposed on chain and can only be installed
//!     seven days later, with the same hash; anyone watching the ledger sees it coming. Pause
//!     stays instant, and no exit is ever gated by governance (see the governance block below).
//!   * **Self-returning links (0.4.0).** A link is claimable only BEFORE its expiry. From the
//!     expiry on, ANYONE may call `return_drop` / `return_pool`, and the only thing those calls
//!     can do is pay the stored amount back to the stored sender. A sender who forgot the link,
//!     or lost the key that made it, loses nothing; nobody has to sign for the money to go home.
//!   * **Limits in the bytecode (0.4.0).** A maximum per link and a maximum for the whole
//!     escrow, checked on every new link against the contract's own token balance. The owner can
//!     lower them at once; raising them waits the same seven days as an upgrade.
//!
//! Non-custodial: the contract is the escrow; it only ever moves the exact stored amount to the
//! link-signed payout, or refunds the original sender after expiry. Checks-effects-interactions
//! throughout; Soroban's synchronous model rules out classic reentrancy.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype,
    panic_with_error, token, xdr::ToXdr, Address, Bytes, BytesN, Env,
};
use stellar_access::ownable::{self as ownable, Ownable};
use stellar_contract_utils::pausable::{self as pausable, Pausable};
use stellar_contract_utils::upgradeable::{self as upgradeable, Upgradeable};
use stellar_macros::{only_owner, when_not_paused};

// SEP-46 contract metadata; `binver` per SEP-49 so explorers can show the deployed version.
contractmeta!(key = "binver", val = "0.4.0");
// SEP-55 build verification: where the source lives, so an explorer can fetch the GitHub build
// attestation for this wasm's sha256 and show the commit it was built from. Baked into the
// source (not passed as a build flag) so every build of this commit carries the same bytes.
contractmeta!(key = "source_repo", val = "github:getlumenia/lumenia");

/// Persistent-storage TTL bumps (~1 day threshold, ~30 days extend at 5s ledgers). A new entry
/// starts at the network's minimum persistent TTL (testnet 120,960 ledgers, about 7 days; mainnet
/// 2,073,600, about 120 days), which is above the threshold, so the bump only fires on an entry
/// that is read close to its end (measured on testnet, 2026-10-09).
const TTL_THRESHOLD: u32 = 17_280;
const TTL_EXTEND: u32 = 518_400;

/// The upgrade delay, in seconds: new bytecode can be installed no sooner than this long after it
/// was proposed (`propose_upgrade` -> `upgrade`). Hard-coded on purpose - an owner-settable delay
/// is one more thing a stolen owner quorum could shorten - and compared against
/// `env.ledger().timestamp()`, the same clock drop expiry uses.
const UPGRADE_DELAY: u64 = 7 * 24 * 60 * 60;

/// How long, in seconds, a proposal stays applicable once its delay has run: `upgrade` and
/// `apply_limits` refuse it after `not_before + PROPOSAL_WINDOW` (`UpgradeLapsed`,
/// `LimitsLapsed`). Seven days of notice only mean something while they are recent: without a
/// window, a proposal left pending for months could be applied at any later moment, by the same
/// owner or a new one, long after anyone stopped expecting it. A lapsed proposal stays readable
/// until it is cancelled, and a new one waits its own full delay. Fourteen days, the grace period
/// of Compound's timelock. Hard-coded for the same reason as the delay.
const PROPOSAL_WINDOW: u64 = 14 * 24 * 60 * 60;

/// Tolerance, in seconds, for a sender whose device clock runs ahead of ledger close time: the
/// apps compute `expiry` as "now + 7 days" on the device, so the horizon must sit a little above
/// the delay or a slightly fast clock would turn every default link into `BadExpiry`.
const EXPIRY_CLOCK_GRACE: u64 = 60 * 60;

/// Upper bound on how far in the future a drop's `expiry` may sit (seconds). It is the upgrade
/// delay plus the clock grace so that every drop alive when an upgrade is proposed has expired
/// (become reclaimable) by the time that upgrade can execute, to within the grace: no drop can
/// outlive, without notice, the rules it was created under. A drop created AFTER a proposal has
/// notice (the `upgrade_proposed` event and `pending_upgrade()`), so it is not capped further.
/// Was 30 days before 0.3.0. On mainnet the minimum persistent TTL outlives it; on testnet an
/// untouched drop can be archived first, and since protocol 23 a later claim or take-back
/// restores it automatically in the same transaction, so archival delays nothing and loses nothing.
const MAX_EXPIRY_HORIZON: u64 = UPGRADE_DELAY + EXPIRY_CLOCK_GRACE;

/// Domain-separation tags folded into the signed message so a signature for one drop kind
/// can never be replayed against the other.
const TAG_SINGLE: u8 = 0x01;
const TAG_GROUP: u8 = 0x02;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyExists = 1,
    NothingHere = 2,
    AlreadyClaimed = 3,
    NotExpired = 4,
    NotSender = 5,
    BadInput = 6,
    DropEmpty = 7,
    AlreadyClaimedThis = 8,
    Expired = 9,
    Overflow = 10,
    NotInitialized = 11,
    BadExpiry = 12,
    /// `propose_upgrade` while a proposal is pending: cancel it first, so a hash can never be
    /// swapped silently under a running delay.
    UpgradePending = 13,
    /// `upgrade` or `cancel_upgrade` with nothing proposed.
    NoPendingUpgrade = 14,
    /// `upgrade` before the proposal's `not_before`.
    UpgradeTooEarly = 15,
    /// `upgrade` with a hash other than the proposed one.
    UpgradeHashMismatch = 16,
    /// `deposit` or `create_drop` for more than the per-link limit.
    OverLinkLimit = 17,
    /// `deposit` or `create_drop` that would lift the escrow's token balance above its limit.
    OverEscrowLimit = 18,
    /// `lower_limits` with a value above the one in force: a raise has to be proposed and wait.
    LimitRaiseNeedsDelay = 19,
    /// `propose_limits` while a limits proposal is pending: cancel it first.
    LimitsPending = 20,
    /// `apply_limits` or `cancel_limits` with nothing proposed.
    NoPendingLimits = 21,
    /// `apply_limits` before the proposal's `not_before`.
    LimitsTooEarly = 22,
    /// `apply_limits` with values other than the proposed ones.
    LimitsMismatch = 23,
    /// `upgrade` more than `PROPOSAL_WINDOW` after the proposal's `not_before`: it lapsed.
    /// Cancel it; a new proposal waits a fresh seven days.
    UpgradeLapsed = 24,
    /// `apply_limits` more than `PROPOSAL_WINDOW` after the proposal's `not_before`.
    LimitsLapsed = 25,
}

#[contracttype]
#[derive(Clone)]
pub struct Drop {
    pub sender: Address,
    pub amount: i128,
    pub expiry: u64,
    pub claimed: bool,
}

#[contracttype]
#[derive(Clone)]
pub struct Pool {
    pub sender: Address,
    pub amount_per: i128,
    pub remaining: i128,
    pub slots: u32,
    pub claimed: u32,
    pub expiry: u64,
}

/// A proposed upgrade waiting out its delay. `not_before == proposed_at + UPGRADE_DELAY`, fixed
/// at proposal time and never moved; `upgrade` must present exactly `wasm_hash`.
#[contracttype]
#[derive(Clone)]
pub struct PendingUpgrade {
    pub wasm_hash: BytesN<32>,
    pub not_before: u64,
    pub proposed_at: u64,
}

/// The escrow's limits, in the token's smallest unit (USDC has seven decimals on Stellar).
/// Absent from storage until the owner first sets them: a contract with no `Limits` entry
/// accepts any amount, exactly as every version before 0.4.0 did.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Limits {
    /// The most one `deposit` or `create_drop` may lock (a group link counts as one link).
    pub per_link: i128,
    /// The most the escrow's own token balance may be once a new link is in.
    pub total: i128,
}

/// Proposed limits waiting out the delay. Same rules as `PendingUpgrade`: `not_before` is fixed
/// at proposal time, and `apply_limits` must present exactly these two values.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingLimits {
    pub per_link: i128,
    pub total: i128,
    pub not_before: u64,
    pub proposed_at: u64,
}

/// VERSIONED storage envelopes (OZ "plan-ahead" migration pattern, SEP-0049). Escrow records
/// outlive contract upgrades, and a bare struct layout cannot be changed later without the host
/// trapping on deserialization of pre-upgrade entries. Wrapping every stored record in a
/// single-variant enum from day one lets a future upgrade ADD a `V2(...)` variant and read both -
/// this cannot be retrofitted safely once real deposits exist.
#[contracttype]
#[derive(Clone)]
pub enum DropEntry {
    V1(Drop),
}

#[contracttype]
#[derive(Clone)]
pub enum PoolEntry {
    V1(Pool),
}

/// Same rule for governance state: the pending-upgrade slot is enum-versioned too.
#[contracttype]
#[derive(Clone)]
pub enum UpgradeEntry {
    V1(PendingUpgrade),
}

#[contracttype]
#[derive(Clone)]
pub enum LimitsEntry {
    V1(Limits),
}

#[contracttype]
#[derive(Clone)]
pub enum PendingLimitsEntry {
    V1(PendingLimits),
}

/* ------------------------------------- events -------------------------------------------
 * One event per state change (audit trail / repudiation resistance). Topic layout keeps the
 * pre-#[contractevent] shape: [fixed name, link], so the link stays the indexable key. The
 * governance events follow the same shape with the wasm hash as the key. The topic names are
 * a contract with the sponsor's watchdog, which decodes them by name: do not rename them.
 * --------------------------------------------------------------------------------------- */

#[contractevent(topics = ["deposit"])]
#[derive(Clone)]
pub struct DepositEvent {
    #[topic]
    pub link: BytesN<32>,
    pub sender: Address,
    pub amount: i128,
    pub expiry: u64,
}

#[contractevent(topics = ["claim"])]
#[derive(Clone)]
pub struct ClaimEvent {
    #[topic]
    pub link: BytesN<32>,
    pub payout: Address,
    pub amount: i128,
}

#[contractevent(topics = ["reclaim"])]
#[derive(Clone)]
pub struct ReclaimEvent {
    #[topic]
    pub link: BytesN<32>,
    pub sender: Address,
    pub amount: i128,
}

#[contractevent(topics = ["newpool"])]
#[derive(Clone)]
pub struct NewPoolEvent {
    #[topic]
    pub link: BytesN<32>,
    pub sender: Address,
    pub amount: i128,
    pub slots: u32,
}

#[contractevent(topics = ["share"])]
#[derive(Clone)]
pub struct ShareEvent {
    #[topic]
    pub link: BytesN<32>,
    pub payout: Address,
    pub amount: i128,
    pub claimed: u32,
}

#[contractevent(topics = ["repool"])]
#[derive(Clone)]
pub struct RepoolEvent {
    #[topic]
    pub link: BytesN<32>,
    pub sender: Address,
    pub amount: i128,
}

/// An unclaimed link went back to its sender through `return_drop`, which anyone may call and
/// nobody has to sign. (`reclaim`, the sender-signed take-back, keeps its own `reclaim` event.)
#[contractevent(topics = ["returned"])]
#[derive(Clone)]
pub struct ReturnEvent {
    #[topic]
    pub link: BytesN<32>,
    pub sender: Address,
    pub amount: i128,
}

/// The unclaimed remainder of a group link went back to its sender through `return_pool`.
#[contractevent(topics = ["pool_returned"])]
#[derive(Clone)]
pub struct PoolReturnEvent {
    #[topic]
    pub link: BytesN<32>,
    pub sender: Address,
    pub amount: i128,
}

/// The limits were tightened (or set for the first time), effective at once.
#[contractevent(topics = ["limits_lowered"])]
#[derive(Clone)]
pub struct LimitsLoweredEvent {
    pub per_link: i128,
    pub total: i128,
}

/// New limits were proposed; they can be applied from `not_before` on, and not before.
#[contractevent(topics = ["limits_proposed"])]
#[derive(Clone)]
pub struct LimitsProposedEvent {
    pub per_link: i128,
    pub total: i128,
    pub not_before: u64,
}

/// The pending limits proposal was withdrawn.
#[contractevent(topics = ["limits_cancelled"])]
#[derive(Clone)]
pub struct LimitsCancelledEvent {
    pub per_link: i128,
    pub total: i128,
}

/// The proposed limits are in force.
#[contractevent(topics = ["limits_applied"])]
#[derive(Clone)]
pub struct LimitsAppliedEvent {
    pub per_link: i128,
    pub total: i128,
}

/// A new wasm was proposed; it can be installed from `not_before` on, and not before.
#[contractevent(topics = ["upgrade_proposed"])]
#[derive(Clone)]
pub struct UpgradeProposedEvent {
    #[topic]
    pub wasm_hash: BytesN<32>,
    pub not_before: u64,
}

/// The pending proposal was withdrawn; nothing can be installed until a new one is made.
#[contractevent(topics = ["upgrade_cancelled"])]
#[derive(Clone)]
pub struct UpgradeCancelledEvent {
    #[topic]
    pub wasm_hash: BytesN<32>,
}

/// The proposed wasm was installed (takes effect when the invocation completes).
#[contractevent(topics = ["upgraded"])]
#[derive(Clone)]
pub struct UpgradedEvent {
    #[topic]
    pub wasm_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// The pinned USDC SAC token address.
    Token,
    /// A one-to-one drop, keyed by the link's Ed25519 public key.
    Drop(BytesN<32>),
    /// A group pool, keyed by the link's Ed25519 public key.
    Pool(BytesN<32>),
    /// Per-payout claim flag for a group pool (link, payout) -> claimed.
    PoolClaimed(BytesN<32>, Address),
    /// The one pending upgrade proposal (instance storage: governance state lives with the
    /// instance, whose TTL the ops already extend). Absent when nothing is proposed.
    PendingUpgrade,
    /// The limits in force (instance storage). Absent until the owner first sets them.
    Limits,
    /// The one pending limits proposal (instance storage). Absent when nothing is proposed.
    PendingLimits,
}

#[contract]
pub struct LumenDrop;

#[contractimpl]
impl LumenDrop {
    /// Deploy-time init: pin the ONE USDC SAC token this escrow escrows, and set the owner
    /// (the upgrade/pause authority - intended to be a multisig account; renounced to immutable
    /// after a professional audit). The owner has NO path that moves escrowed funds (invariant
    /// 13), and cannot install bytecode without the seven-day notice (invariant 15).
    pub fn __constructor(env: Env, token: Address, owner: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        ownable::set_owner(&env, &owner);
        upgradeable::set_schema_version(&env, 1);
    }

    /* --------------------------- one-to-one link drop --------------------------- */

    /// Sender locks `amount` USDC for whoever holds the link secret for `link` (its Ed25519
    /// public key). `expiry` is a unix timestamp; after it, an unclaimed drop is reclaimable.
    ///
    /// Pause and the limits gate ONLY the two escrow-creating entrypoints (`deposit` +
    /// `create_drop`). `claim`/`claim_share`, `return_drop`/`return_pool` and
    /// `reclaim`/`reclaim_pool` are NEVER pausable and never limit-checked, so no owner action,
    /// pause or limit can keep money in (invariant 14). Money leaves only to the payout a valid
    /// claim signed before the expiry, or to the stored sender from the expiry on; while the
    /// stored sender cannot hold the token (trustline removed, account merged, issuer freeze),
    /// a link past its expiry waits in escrow until that account can receive again.
    #[when_not_paused]
    pub fn deposit(
        env: Env,
        from: Address,
        link: BytesN<32>,
        amount: i128,
        expiry: u64,
    ) -> Result<(), Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::BadInput);
        }
        Self::check_expiry(&env, expiry)?;
        let key = DataKey::Drop(link.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyExists);
        }
        let usdc = token::Client::new(&env, &Self::token(&env)?);
        Self::check_limits(&env, &usdc, amount)?;
        // Pull the sender's USDC into the escrow (the sender authorized above).
        usdc.transfer(&from, env.current_contract_address(), &amount);
        env.storage().persistent().set(
            &key,
            &DropEntry::V1(Drop { sender: from.clone(), amount, expiry, claimed: false }),
        );
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        DepositEvent { link, sender: from, amount, expiry }.publish(&env);
        Ok(())
    }

    /// Claim a one-to-one drop to the chosen `payout`. Submittable by ANYONE (a relayer paying
    /// the fee): the funds go ONLY to `payout`, and only if the link key signed exactly this
    /// (contract, network, link, payout). No `require_auth` - the Ed25519 signature IS the
    /// authorization, which is what makes it walletless + gasless.
    ///
    /// Claimable only BEFORE `expiry` (since 0.4.0, as `claim_share` always was). From the
    /// expiry on the only exits are the two that pay the sender, `return_drop` and `reclaim`, so
    /// a return and a late claim can never race for the same money (invariant 19).
    pub fn claim(env: Env, link: BytesN<32>, payout: Address, sig: BytesN<64>) -> Result<(), Error> {
        let key = DataKey::Drop(link.clone());
        let DropEntry::V1(mut d) =
            env.storage().persistent().get(&key).ok_or(Error::NothingHere)?;
        if d.claimed {
            return Err(Error::AlreadyClaimed);
        }
        if env.ledger().timestamp() >= d.expiry {
            return Err(Error::Expired);
        }
        // In-contract anti-drain: the link key must have signed THIS payout. ed25519_verify
        // panics (traps the tx) if the signature is wrong - the relayer cannot redirect funds.
        let msg = Self::message(&env, TAG_SINGLE, &link, &payout);
        env.crypto().ed25519_verify(&link, &msg, &sig);

        d.claimed = true; // effects before interaction
        env.storage().persistent().set(&key, &DropEntry::V1(d.clone()));
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        token::Client::new(&env, &Self::token(&env)?).transfer(
            &env.current_contract_address(),
            &payout,
            &d.amount,
        );
        ClaimEvent { link, payout, amount: d.amount }.publish(&env);
        Ok(())
    }

    /// After expiry, the original sender takes an unclaimed drop back with their own signature.
    /// Kept for every client that already calls it; since 0.4.0 `return_drop` does the same
    /// without the signature.
    pub fn reclaim(env: Env, link: BytesN<32>) -> Result<(), Error> {
        let d = Self::expired_drop(&env, &link)?;
        d.sender.require_auth();
        let d = Self::refund_drop(&env, &link, d)?;
        ReclaimEvent { link, sender: d.sender, amount: d.amount }.publish(&env);
        Ok(())
    }

    /// After expiry, ANYONE may send an unclaimed drop back to its sender. No `require_auth` and
    /// no signature: the caller chooses nothing, the stored amount can only reach the stored
    /// sender, and the same single-use flag as `claim`/`reclaim` makes it happen at most once
    /// (invariant 18). Never pausable. This is what lets a relayer return forgotten money on a
    /// schedule, and what makes a link safe to send from a device that is later lost.
    pub fn return_drop(env: Env, link: BytesN<32>) -> Result<(), Error> {
        let d = Self::expired_drop(&env, &link)?;
        let d = Self::refund_drop(&env, &link, d)?;
        ReturnEvent { link, sender: d.sender, amount: d.amount }.publish(&env);
        Ok(())
    }

    pub fn get_drop(env: Env, link: BytesN<32>) -> Option<Drop> {
        env.storage()
            .persistent()
            .get(&DataKey::Drop(link))
            .map(|DropEntry::V1(d)| d)
    }

    /* ------------------------------- group drop -------------------------------- */

    /// Fund a pool of `slots` equal shares behind `link`. `amount` USDC is pulled from `from`;
    /// each of the first `slots` distinct payouts claims `amount / slots`. Pause-gated like
    /// `deposit` (new escrow only - exits are never pausable, invariant 14).
    #[when_not_paused]
    pub fn create_drop(
        env: Env,
        from: Address,
        link: BytesN<32>,
        amount: i128,
        slots: u32,
        expiry: u64,
    ) -> Result<(), Error> {
        from.require_auth();
        if amount <= 0 || slots == 0 || amount < slots as i128 {
            return Err(Error::BadInput);
        }
        Self::check_expiry(&env, expiry)?;
        let key = DataKey::Pool(link.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyExists);
        }
        // slots != 0 guarded above; checked form keeps the arithmetic explicit for the linters.
        let amount_per = amount.checked_div(slots as i128).ok_or(Error::Overflow)?;
        let usdc = token::Client::new(&env, &Self::token(&env)?);
        Self::check_limits(&env, &usdc, amount)?;
        usdc.transfer(&from, env.current_contract_address(), &amount);
        env.storage().persistent().set(
            &key,
            &PoolEntry::V1(Pool {
                sender: from.clone(),
                amount_per,
                remaining: amount,
                slots,
                claimed: 0,
                expiry,
            }),
        );
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        NewPoolEvent { link, sender: from, amount, slots }.publish(&env);
        Ok(())
    }

    /// Claim one share of a group pool to `payout`. Submittable by anyone (relayer). Each
    /// distinct payout may claim at most once; funds go only to the link-signed payout.
    pub fn claim_share(
        env: Env,
        link: BytesN<32>,
        payout: Address,
        sig: BytesN<64>,
    ) -> Result<(), Error> {
        let key = DataKey::Pool(link.clone());
        let PoolEntry::V1(mut p) =
            env.storage().persistent().get(&key).ok_or(Error::NothingHere)?;
        // Claims are only valid BEFORE expiry; after it, ONLY reclaim_pool may move funds.
        // Without this gate, a sender could reclaim the pool AND then claim its shares out of
        // the contract's shared token balance - draining OTHER drops' escrow (double-spend).
        if env.ledger().timestamp() >= p.expiry {
            return Err(Error::Expired);
        }
        // Guard on `remaining` too, not just the slot counter. In every reachable state the two
        // conditions coincide (they move together in claim_share and reclaim_pool closes both at
        // once), so this arm is DELIBERATELY REDUNDANT defense-in-depth: if a future edit ever
        // lets the counter and the balance diverge, the pool still cannot over-draw its own
        // escrow. Mutation testing flags the `||` as equivalent for exactly this reason - that is
        // the intent, not a missing test.
        if p.claimed >= p.slots || p.remaining < p.amount_per {
            return Err(Error::DropEmpty);
        }
        let claimed_key = DataKey::PoolClaimed(link.clone(), payout.clone());
        if env.storage().persistent().has(&claimed_key) {
            return Err(Error::AlreadyClaimedThis);
        }
        let msg = Self::message(&env, TAG_GROUP, &link, &payout);
        env.crypto().ed25519_verify(&link, &msg, &sig);

        // Both guarded above (claimed < slots, remaining >= amount_per); checked forms make the
        // implicit safety explicit and revert (never wrap) if a future edit breaks a guard.
        p.claimed = p.claimed.checked_add(1).ok_or(Error::Overflow)?;
        p.remaining = p.remaining.checked_sub(p.amount_per).ok_or(Error::Overflow)?;
        env.storage().persistent().set(&claimed_key, &true);
        env.storage().persistent().extend_ttl(&claimed_key, TTL_THRESHOLD, TTL_EXTEND);
        env.storage().persistent().set(&key, &PoolEntry::V1(p.clone()));
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        token::Client::new(&env, &Self::token(&env)?).transfer(
            &env.current_contract_address(),
            &payout,
            &p.amount_per,
        );
        ShareEvent { link, payout, amount: p.amount_per, claimed: p.claimed }.publish(&env);
        Ok(())
    }

    /// After expiry, the sender takes back any unclaimed shares (and dust) of a pool with their
    /// own signature. Kept for existing clients; `return_pool` does the same without it.
    pub fn reclaim_pool(env: Env, link: BytesN<32>) -> Result<(), Error> {
        let p = Self::expired_pool(&env, &link)?;
        p.sender.require_auth();
        let (sender, amount) = Self::refund_pool(&env, &link, p)?;
        RepoolEvent { link, sender, amount }.publish(&env);
        Ok(())
    }

    /// After expiry, ANYONE may send a pool's unclaimed shares (and dust) back to its sender.
    /// The group-link twin of `return_drop`: no authorization, one possible payee, at most once,
    /// never pausable (invariant 18).
    pub fn return_pool(env: Env, link: BytesN<32>) -> Result<(), Error> {
        let p = Self::expired_pool(&env, &link)?;
        let (sender, amount) = Self::refund_pool(&env, &link, p)?;
        PoolReturnEvent { link, sender, amount }.publish(&env);
        Ok(())
    }

    pub fn get_pool(env: Env, link: BytesN<32>) -> Option<Pool> {
        env.storage()
            .persistent()
            .get(&DataKey::Pool(link))
            .map(|PoolEntry::V1(p)| p)
    }

    /* ---------------------- governance: the two-step upgrade timelock ---------------------- */

    /// Step one of an upgrade: the owner announces the exact wasm hash it intends to install.
    /// The proposal becomes executable at `now + UPGRADE_DELAY` (seven days) and never earlier,
    /// and stays so for `PROPOSAL_WINDOW` (fourteen days) more; `upgrade` must then present the
    /// same hash. Refused while another proposal is pending
    /// (`UpgradePending`): a hash cannot be swapped under a running delay, the owner must
    /// `cancel_upgrade` first, which is itself an on-chain event. `operator` is kept for shape
    /// parity with `upgrade`; what gates the call is the stored owner's authorization.
    #[only_owner]
    pub fn propose_upgrade(
        env: Env,
        new_wasm_hash: BytesN<32>,
        _operator: Address,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::PendingUpgrade) {
            return Err(Error::UpgradePending);
        }
        let now = env.ledger().timestamp();
        let not_before = now.checked_add(UPGRADE_DELAY).ok_or(Error::Overflow)?;
        env.storage().instance().set(
            &DataKey::PendingUpgrade,
            &UpgradeEntry::V1(PendingUpgrade {
                wasm_hash: new_wasm_hash.clone(),
                not_before,
                proposed_at: now,
            }),
        );
        UpgradeProposedEvent { wasm_hash: new_wasm_hash, not_before }.publish(&env);
        Ok(())
    }

    /// Withdraw the pending proposal. After this, `upgrade` fails until a new proposal has
    /// waited out a fresh seven days. Refused when nothing is pending (`NoPendingUpgrade`).
    #[only_owner]
    pub fn cancel_upgrade(env: Env, _operator: Address) -> Result<(), Error> {
        let UpgradeEntry::V1(p) = env
            .storage()
            .instance()
            .get(&DataKey::PendingUpgrade)
            .ok_or(Error::NoPendingUpgrade)?;
        env.storage().instance().remove(&DataKey::PendingUpgrade);
        UpgradeCancelledEvent { wasm_hash: p.wasm_hash }.publish(&env);
        Ok(())
    }

    /// The pending proposal, if any: what hash is coming and from when. Read it before trusting
    /// a drop that will still be live at `not_before`. It can be installed only up to
    /// `not_before + PROPOSAL_WINDOW` (fourteen days); after that it reads back until cancelled
    /// but can never run.
    pub fn pending_upgrade(env: Env) -> Option<PendingUpgrade> {
        env.storage()
            .instance()
            .get(&DataKey::PendingUpgrade)
            .map(|UpgradeEntry::V1(p)| p)
    }

    /* --------------------------- governance: the escrow's limits --------------------------- */

    /// The limits in force, or `None` when the owner has never set any (no limit).
    pub fn limits(env: Env) -> Option<Limits> {
        env.storage().instance().get(&DataKey::Limits).map(|LimitsEntry::V1(l)| l)
    }

    /// The pending limits proposal, if any: which values are coming and from when. It can be
    /// applied only up to `not_before + PROPOSAL_WINDOW` (fourteen days).
    pub fn pending_limits(env: Env) -> Option<PendingLimits> {
        env.storage()
            .instance()
            .get(&DataKey::PendingLimits)
            .map(|PendingLimitsEntry::V1(p)| p)
    }

    /// Tighten the limits, effective at once: neither value may be above the one in force. With
    /// no limits set yet, any pair is a tightening, which is how the first limits are installed.
    /// Zero is allowed and simply refuses every new link, as `pause` does. A pending proposal is
    /// left alone: it was announced, and it still needs its full delay.
    #[only_owner]
    pub fn lower_limits(
        env: Env,
        per_link: i128,
        total: i128,
        _operator: Address,
    ) -> Result<(), Error> {
        Self::check_limit_values(per_link, total)?;
        if let Some(LimitsEntry::V1(now)) = env.storage().instance().get(&DataKey::Limits) {
            if per_link > now.per_link || total > now.total {
                return Err(Error::LimitRaiseNeedsDelay);
            }
        }
        env.storage()
            .instance()
            .set(&DataKey::Limits, &LimitsEntry::V1(Limits { per_link, total }));
        LimitsLoweredEvent { per_link, total }.publish(&env);
        Ok(())
    }

    /// Step one of any change that loosens a limit: announce the new pair. It can be applied at
    /// `now + UPGRADE_DELAY` (seven days) and never earlier, nor more than `PROPOSAL_WINDOW` after
    /// that (`LimitsLapsed`), and only one proposal can be pending
    /// (`LimitsPending`), so the announced values cannot be swapped under a running delay.
    #[only_owner]
    pub fn propose_limits(
        env: Env,
        per_link: i128,
        total: i128,
        _operator: Address,
    ) -> Result<(), Error> {
        Self::check_limit_values(per_link, total)?;
        if env.storage().instance().has(&DataKey::PendingLimits) {
            return Err(Error::LimitsPending);
        }
        let now = env.ledger().timestamp();
        let not_before = now.checked_add(UPGRADE_DELAY).ok_or(Error::Overflow)?;
        env.storage().instance().set(
            &DataKey::PendingLimits,
            &PendingLimitsEntry::V1(PendingLimits { per_link, total, not_before, proposed_at: now }),
        );
        LimitsProposedEvent { per_link, total, not_before }.publish(&env);
        Ok(())
    }

    /// Withdraw the pending limits proposal. Refused when nothing is pending.
    #[only_owner]
    pub fn cancel_limits(env: Env, _operator: Address) -> Result<(), Error> {
        let PendingLimitsEntry::V1(p) = env
            .storage()
            .instance()
            .get(&DataKey::PendingLimits)
            .ok_or(Error::NoPendingLimits)?;
        env.storage().instance().remove(&DataKey::PendingLimits);
        LimitsCancelledEvent { per_link: p.per_link, total: p.total }.publish(&env);
        Ok(())
    }

    /// Step two: put the PROPOSED limits in force, no sooner than their `not_before` and no later
    /// than `PROPOSAL_WINDOW` after it (`LimitsLapsed`). The caller must present the same two
    /// values, as `upgrade` must present the proposed hash.
    #[only_owner]
    pub fn apply_limits(
        env: Env,
        per_link: i128,
        total: i128,
        _operator: Address,
    ) -> Result<(), Error> {
        let PendingLimitsEntry::V1(p) = env
            .storage()
            .instance()
            .get(&DataKey::PendingLimits)
            .ok_or(Error::NoPendingLimits)?;
        if p.per_link != per_link || p.total != total {
            return Err(Error::LimitsMismatch);
        }
        let now = env.ledger().timestamp();
        if now < p.not_before {
            return Err(Error::LimitsTooEarly);
        }
        if now > p.not_before.checked_add(PROPOSAL_WINDOW).ok_or(Error::Overflow)? {
            return Err(Error::LimitsLapsed);
        }
        env.storage().instance().remove(&DataKey::PendingLimits);
        env.storage()
            .instance()
            .set(&DataKey::Limits, &LimitsEntry::V1(Limits { per_link, total }));
        LimitsAppliedEvent { per_link, total }.publish(&env);
        Ok(())
    }

    /* --------------------------------- helpers --------------------------------- */

    /// The EXACT bytes the link key must sign for a claim. Exposed as a view so the client can
    /// build the identical message (or simulate this) - signature parity is critical. Layout:
    ///   tag(1) ++ network_id(32) ++ contract_address_xdr ++ link_pubkey(32) ++ payout_xdr
    /// Binding contract + network blocks cross-contract / cross-network replay.
    pub fn claim_message(env: Env, kind: u32, link: BytesN<32>, payout: Address) -> Bytes {
        let tag = if kind == 2 { TAG_GROUP } else { TAG_SINGLE };
        Self::message(&env, tag, &link, &payout)
    }

    fn message(env: &Env, tag: u8, link: &BytesN<32>, payout: &Address) -> Bytes {
        let mut m = Bytes::new(env);
        m.push_back(tag);
        m.append(&Bytes::from_array(env, &env.ledger().network_id().to_array()));
        m.append(&env.current_contract_address().to_xdr(env));
        m.append(&Bytes::from_array(env, &link.to_array()));
        m.append(&payout.clone().to_xdr(env));
        m
    }

    /// `expiry` must sit in `(now, now + MAX_EXPIRY_HORIZON]` - a past expiry would make a drop
    /// reclaim-only on arrival, and one beyond the upgrade delay could still be live when an
    /// upgrade proposed after it executes (see `MAX_EXPIRY_HORIZON`).
    fn check_expiry(env: &Env, expiry: u64) -> Result<(), Error> {
        let now = env.ledger().timestamp();
        if expiry <= now || expiry > now.saturating_add(MAX_EXPIRY_HORIZON) {
            return Err(Error::BadExpiry);
        }
        Ok(())
    }

    fn token(env: &Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)
    }

    /// A new link of `amount` must fit both limits, when limits are set. The escrow-wide check
    /// reads the token's own ledger entry for this contract, the one number nothing in this
    /// contract can misreport: what the escrow would hold once the link is in. USDC that reached
    /// the contract outside `deposit`/`create_drop` counts too, so the comparison errs toward
    /// refusing (invariant 20).
    fn check_limits(env: &Env, usdc: &token::Client, amount: i128) -> Result<(), Error> {
        let Some(LimitsEntry::V1(l)) = env.storage().instance().get(&DataKey::Limits) else {
            return Ok(());
        };
        if amount > l.per_link {
            return Err(Error::OverLinkLimit);
        }
        let held = usdc.balance(&env.current_contract_address());
        if held.checked_add(amount).ok_or(Error::Overflow)? > l.total {
            return Err(Error::OverEscrowLimit);
        }
        Ok(())
    }

    fn check_limit_values(per_link: i128, total: i128) -> Result<(), Error> {
        if per_link < 0 || total < 0 {
            return Err(Error::BadInput);
        }
        Ok(())
    }

    /// The drop behind `link`, provided it is still unpaid and its expiry has passed: the one
    /// state in which money may go back to the sender.
    fn expired_drop(env: &Env, link: &BytesN<32>) -> Result<Drop, Error> {
        let DropEntry::V1(d) = env
            .storage()
            .persistent()
            .get(&DataKey::Drop(link.clone()))
            .ok_or(Error::NothingHere)?;
        if d.claimed {
            return Err(Error::AlreadyClaimed);
        }
        if env.ledger().timestamp() < d.expiry {
            return Err(Error::NotExpired);
        }
        Ok(d)
    }

    /// Mark the drop paid, then pay its stored amount to its stored sender. The ONLY code that
    /// moves a single drop back, shared by `reclaim` and `return_drop`; effects before the
    /// interaction.
    fn refund_drop(env: &Env, link: &BytesN<32>, mut d: Drop) -> Result<Drop, Error> {
        d.claimed = true;
        env.storage().persistent().set(&DataKey::Drop(link.clone()), &DropEntry::V1(d.clone()));
        token::Client::new(env, &Self::token(env)?).transfer(
            &env.current_contract_address(),
            &d.sender,
            &d.amount,
        );
        Ok(d)
    }

    /// The pool behind `link`, provided its expiry has passed.
    fn expired_pool(env: &Env, link: &BytesN<32>) -> Result<Pool, Error> {
        let PoolEntry::V1(p) = env
            .storage()
            .persistent()
            .get(&DataKey::Pool(link.clone()))
            .ok_or(Error::NothingHere)?;
        if env.ledger().timestamp() < p.expiry {
            return Err(Error::NotExpired);
        }
        Ok(p)
    }

    /// Close the pool, then pay what is left of it to its stored sender. The ONLY code that
    /// moves a pool's remainder back, shared by `reclaim_pool` and `return_pool`.
    fn refund_pool(env: &Env, link: &BytesN<32>, mut p: Pool) -> Result<(Address, i128), Error> {
        let amount = p.remaining;
        if amount <= 0 {
            return Err(Error::DropEmpty);
        }
        p.remaining = 0;
        p.claimed = p.slots; // CLOSE the pool: after a refund no claim_share can ever pass its guard
        env.storage().persistent().set(&DataKey::Pool(link.clone()), &PoolEntry::V1(p.clone()));
        token::Client::new(env, &Self::token(env)?).transfer(
            &env.current_contract_address(),
            &p.sender,
            &amount,
        );
        Ok((p.sender, amount))
    }
}

/* ------------------------- governance: the upgrade/pause safety net -------------------------
 * Posture: upgradeable-with-safety-net NOW -> renounce-to-immutable AFTER the professional audit
 * (SEP-49 + the OZ-endorsed sequence). Hard properties:
 *   invariant 13 - the owner has NO entrypoint that can move escrowed funds: the ONLY
 *     `token.transfer` sites that pay out are `claim`/`claim_share` (link-signature-gated, to
 *     the signed payout) and the two refund helpers behind `reclaim`/`return_drop` and
 *     `reclaim_pool`/`return_pool` (expiry-gated, to the stored sender). The owner surface is
 *     propose/cancel/upgrade, the limits, pause/unpause and the ownership functions.
 *     SCOPE, stated plainly: that holds for THIS bytecode. `upgrade` installs different bytecode,
 *     so it is the one owner power this invariant cannot bind - an owner-key compromise is, after
 *     the delay, an arbitrary upgrade. Hence the timelock in the bytecode plus a multisig owner
 *     now, renounce-to-immutable after audit.
 *   invariant 14 - pause and the limits gate ONLY `deposit`/`create_drop`; every exit stays
 *     callable, so no reachable state can trap escrowed funds.
 *   invariants 15-17 - an upgrade needs a prior `propose_upgrade` of the SAME hash at least
 *     UPGRADE_DELAY old; `cancel_upgrade` clears it and `propose_upgrade` refuses while one is
 *     pending; neither pause nor any exit ever waits on the timelock. Drop expiry is bounded by
 *     the delay (plus a clock grace), so a drop alive at a proposal has expired by the time the
 *     proposal can execute: an upgrade cannot change the rules under a drop without notice.
 *   invariants 18-19 - from its expiry on, an unpaid link can only go back to its stored sender,
 *     and anyone may send it there; before its expiry it can only be claimed. The two windows do
 *     not overlap, so a return and a claim cannot race.
 *   invariants 20-21 - a new link is refused when it is above the per-link limit or would lift
 *     the escrow's token balance above the escrow limit; the owner can tighten the limits at
 *     once, and loosening them needs a proposal at least UPGRADE_DELAY old with the same values.
 * The delay is enforced HERE, in the bytecode, not by the owner's tooling: the owner is intended
 *   to be a multisig account, and a stolen quorum still has to announce new code seven days
 *   ahead, where the sponsor's watchdog (and anyone else) can see it and pause new escrow.
 * Renounce = a final upgrade to a wasm with the upgrade entrypoint REMOVED (bytecode-level
 *   immutability), not a dead admin address. `Ownable::renounce_ownership` additionally lets the
 *   owner permanently lock all #[only_owner] surfaces ahead of that.
 * ------------------------------------------------------------------------------------------ */

#[contractimpl]
impl Upgradeable for LumenDrop {
    /// Step two of an upgrade: install the PROPOSED wasm, no sooner than its `not_before` and no
    /// later than `PROPOSAL_WINDOW` after it.
    /// Keeps the OpenZeppelin `Upgradeable` trait and its `(new_wasm_hash, operator)` shape so
    /// the standard `UpgradeableClient`, the ops scripts and the runbook stay valid; the trait
    /// fixes a unit return, so the refusals are raised with `panic_with_error!`, which reaches
    /// callers as the same contract error codes a `Result` would (`NoPendingUpgrade`,
    /// `UpgradeHashMismatch`, `UpgradeTooEarly`, `UpgradeLapsed`). Checks, then effects (slot cleared, schema
    /// version bumped, `upgraded` emitted), then the swap, which the host applies when the
    /// invocation completes. Storage is preserved; `DropEntry`/`PoolEntry` versioned enums
    /// guarantee old records stay readable. Owner-gated; this entrypoint is deleted entirely in
    /// the post-audit immutability upgrade.
    #[only_owner]
    fn upgrade(e: &Env, new_wasm_hash: BytesN<32>, _operator: Address) {
        let UpgradeEntry::V1(p) = match e.storage().instance().get(&DataKey::PendingUpgrade) {
            Some(entry) => entry,
            None => panic_with_error!(e, Error::NoPendingUpgrade),
        };
        if p.wasm_hash != new_wasm_hash {
            panic_with_error!(e, Error::UpgradeHashMismatch);
        }
        let now = e.ledger().timestamp();
        if now < p.not_before {
            panic_with_error!(e, Error::UpgradeTooEarly);
        }
        let Some(last) = p.not_before.checked_add(PROPOSAL_WINDOW) else {
            panic_with_error!(e, Error::Overflow)
        };
        if now > last {
            panic_with_error!(e, Error::UpgradeLapsed);
        }
        e.storage().instance().remove(&DataKey::PendingUpgrade);
        // The schema marker counts installs made through THIS timelocked `upgrade` (1 at
        // construction, +1 per install). 0.2.0's one-step `upgrade` did not count, so an escrow
        // deployed as 0.2.0 reads one less than its number of installs (2 after 0.2.0 -> 0.3.0
        // -> 0.4.0). A future wasm that changes a record layout still ships its own migration guard.
        let Some(next) = upgradeable::get_schema_version(e).checked_add(1) else {
            panic_with_error!(e, Error::Overflow)
        };
        upgradeable::set_schema_version(e, next);
        UpgradedEvent { wasm_hash: new_wasm_hash.clone() }.publish(e);
        upgradeable::upgrade(e, &new_wasm_hash);
    }
}

#[contractimpl]
impl Pausable for LumenDrop {
    fn paused(e: &Env) -> bool {
        pausable::paused(e)
    }

    /// Emergency brake: stops NEW escrow only (deposit/create_drop). Exits never pause. Instant
    /// by design - the brake is never behind the upgrade delay.
    #[only_owner]
    fn pause(e: &Env, _caller: Address) {
        pausable::pause(e);
    }

    #[only_owner]
    fn unpause(e: &Env, _caller: Address) {
        pausable::unpause(e);
    }
}

/// Two-step ownership transfer + renounce, straight from OZ (spelled out because
/// `#[contractimpl]` only exports methods physically present in the impl block).
#[contractimpl]
impl Ownable for LumenDrop {
    fn get_owner(e: &Env) -> Option<Address> {
        ownable::get_owner(e)
    }

    fn transfer_ownership(e: &Env, new_owner: Address, live_until_ledger: u32) {
        ownable::transfer_ownership(e, &new_owner, live_until_ledger);
    }

    fn accept_ownership(e: &Env) {
        ownable::accept_ownership(e);
    }

    fn renounce_ownership(e: &Env) {
        ownable::renounce_ownership(e);
    }
}

#[cfg(test)]
mod test;
#[cfg(test)]
mod rehearsal;

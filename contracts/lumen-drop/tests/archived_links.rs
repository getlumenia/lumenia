//! What happens to a link nobody touched for so long that the network archived it.
//!
//! A ledger entry lives a limited number of ledgers. Past that it is archived, and since protocol 23
//! the next transaction that names it restores it on the way in; the SDK's test environment does the
//! same. So money must never depend on somebody keeping an entry alive, and, the half that matters
//! for theft, a link already paid must not read as unpaid after its record went away and came back.
//!
//! Every test below lets ALL of the escrow's state run out at once: the link, the per-payout flags of
//! a group link, the contract's own instance and the token's. What it does not show is the network's
//! side of a restore (the transaction lists the archived entries and pays their rent).
#![allow(clippy::unwrap_used, clippy::arithmetic_side_effects)]

use ed25519_dalek::{Signer, SigningKey};
use lumen_drop::{DataKey, Error, LumenDrop, LumenDropClient};
use soroban_sdk::testutils::storage::Persistent as _;
use soroban_sdk::testutils::{Address as _, EnvTestConfig, Ledger as _};
use soroban_sdk::{token, Address, BytesN, Env};

/// The shortest life the network gives a new entry, in ledgers; a restored one gets it again.
const SHORTEST_LIFE: u32 = 4_096;
const EXPIRY: u64 = 1_000_000;

struct Escrow<'a> {
    env: Env,
    id: Address,
    drops: LumenDropClient<'a>,
    usdc: token::Client<'a>,
    sender: Address,
    key: SigningKey,
    link: BytesN<32>,
}

/// An escrow, a sender holding 100, and the key of the one link each test uses.
fn escrow<'a>() -> Escrow<'a> {
    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.ledger().with_mut(|l| {
        l.timestamp = EXPIRY - 7 * 24 * 60 * 60;
        l.min_persistent_entry_ttl = SHORTEST_LIFE;
    });
    env.mock_all_auths();
    let usdc = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let id = env.register(LumenDrop, (usdc.clone(), Address::generate(&env)));
    let sender = Address::generate(&env);
    token::StellarAssetClient::new(&env, &usdc).mint(&sender, &100);
    let key = SigningKey::from_bytes(&[42; 32]);
    Escrow {
        drops: LumenDropClient::new(&env, &id),
        usdc: token::Client::new(&env, &usdc),
        link: BytesN::from_array(&env, &key.verifying_key().to_bytes()),
        id,
        sender,
        key,
        env,
    }
}

impl Escrow<'_> {
    fn ttl(&self, key: &DataKey) -> u32 {
        self.env.as_contract(&self.id, || self.env.storage().persistent().get_ttl(key))
    }

    /// Let the ledgers run until `key` is archived, and every entry with no longer a life. The clock stays.
    fn archive(&self, key: &DataKey) {
        let life = self.ttl(key);
        self.env.ledger().with_mut(|l| l.sequence_number += life + 1);
    }

    /// The entry came back with a new entry's life: it HAD run out, this was no read of a live one.
    fn assert_restored(&self, key: &DataKey) {
        assert_eq!(self.ttl(key), SHORTEST_LIFE - 1);
    }

    fn expire(&self) {
        self.env.ledger().with_mut(|l| l.timestamp = EXPIRY);
    }

    /// The link key's signature for `payout`, over the bytes the contract rebuilds. `kind` 1 is a
    /// single link, 2 a group link.
    fn signature(&self, kind: u32, payout: &Address) -> BytesN<64> {
        let message = self.drops.claim_message(&kind, &self.link, payout);
        let bytes: Vec<u8> = message.iter().collect();
        BytesN::from_array(&self.env, &self.key.sign(&bytes).to_bytes())
    }
}

#[test]
fn an_archived_link_is_returned_whole_and_once() {
    let e = escrow();
    let record = DataKey::Drop(e.link.clone());
    e.drops.deposit(&e.sender, &e.link, &60, &EXPIRY);
    e.archive(&record);
    e.expire();

    assert_eq!(e.drops.get_drop(&e.link).unwrap().amount, 60);
    e.assert_restored(&record);

    e.archive(&record);
    e.drops.return_drop(&e.link);
    assert_eq!((e.usdc.balance(&e.sender), e.usdc.balance(&e.id)), (100, 0));

    // Archived again after it was paid: it comes back paid.
    e.archive(&record);
    assert_eq!(e.drops.try_return_drop(&e.link), Err(Ok(Error::AlreadyClaimed)));
    assert_eq!(e.drops.try_reclaim(&e.link), Err(Ok(Error::AlreadyClaimed)));
}

#[test]
fn an_archived_link_still_pays_its_claim_and_only_one() {
    let e = escrow();
    let record = DataKey::Drop(e.link.clone());
    e.drops.deposit(&e.sender, &e.link, &60, &EXPIRY);
    e.archive(&record);

    let payout = Address::generate(&e.env);
    let signature = e.signature(1, &payout);
    e.drops.claim(&e.link, &payout, &signature);
    assert_eq!((e.usdc.balance(&payout), e.usdc.balance(&e.id)), (60, 0));

    // The replay that would matter: the paid record gone from the live state, the signature public.
    e.archive(&record);
    assert_eq!(e.drops.try_claim(&e.link, &payout, &signature), Err(Ok(Error::AlreadyClaimed)));
    // And the link's id stays taken: a second deposit cannot give the old signature new money.
    e.archive(&record);
    assert_eq!(
        e.drops.try_deposit(&e.sender, &e.link, &10, &EXPIRY),
        Err(Ok(Error::AlreadyExists))
    );
    assert_eq!(e.usdc.balance(&e.id), 0);
}

#[test]
fn an_archived_group_link_remembers_who_was_paid() {
    let e = escrow();
    let pool = DataKey::Pool(e.link.clone());
    e.drops.create_drop(&e.sender, &e.link, &90, &3, &EXPIRY);

    let first = Address::generate(&e.env);
    let paid = DataKey::PoolClaimed(e.link.clone(), first.clone());
    let signature = e.signature(2, &first);
    e.drops.claim_share(&e.link, &first, &signature);

    // The pool's record and the flag that says `first` has had a share were written together and run
    // out together. Both come back, so the same signature buys no second share.
    e.archive(&pool);
    assert_eq!(
        e.drops.try_claim_share(&e.link, &first, &signature),
        Err(Ok(Error::AlreadyClaimedThis))
    );
    e.assert_restored(&paid);

    e.archive(&pool);
    let second = Address::generate(&e.env);
    e.drops.claim_share(&e.link, &second, &e.signature(2, &second));
    assert_eq!((e.usdc.balance(&first), e.usdc.balance(&second)), (30, 30));

    e.archive(&pool);
    e.expire();
    e.drops.return_pool(&e.link);
    assert_eq!((e.usdc.balance(&e.sender), e.usdc.balance(&e.id)), (40, 0));
    e.archive(&pool);
    assert_eq!(e.drops.try_return_pool(&e.link), Err(Ok(Error::DropEmpty)));
}

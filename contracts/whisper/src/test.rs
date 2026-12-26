extern crate std;
use super::*;
use soroban_sdk::{
    crypto::bls12_381::Bls12381Fr as Fr,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    U256,
};

const PRICE: i128 = 1_000_000;
const FEE: i128 = 200_000;

struct World {
    env: Env,
    app: Ink402WhisperClient<'static>,
    money: TokenClient<'static>,
    helper: Address,
    author: Address,
    id: BytesN<32>,
    key: G1,
}

fn scalar(env: &Env, n: u32) -> Fr {
    Fr::from_u256(U256::from_u32(env, n))
}

fn g2(env: &Env, n: u32) -> G2 {
    let bls = env.crypto().bls12_381();
    bls.g2_mul(&-G2::from_array(env, &MINUS_G2), &scalar(env, n))
}

fn g1(env: &Env, n: u32) -> G1 {
    // Any fixed point works as the base, as long as both sides use it with the matching G2 key.
    // The standard generator, taken from the BLS12-381 specification.
    const BASE: [u8; 96] = *include_bytes!("g1.bin");
    env.crypto()
        .bls12_381()
        .g1_mul(&G1::from_array(env, &BASE), &scalar(env, n))
}

fn world() -> World {
    let env = Env::default();
    env.mock_all_auths();
    let issuer = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = issuer.address();
    let helper = Address::generate(&env);
    let contract = env.register(Ink402Whisper, (&token,));
    let app = Ink402WhisperClient::new(&env, &contract);
    let author = Address::generate(&env);
    StellarAssetClient::new(&env, &token).mint(&author, &FEE);

    let id = BytesN::from_array(&env, &[7; 32]);
    let bls = env.crypto().bls12_381();
    let point = bls.hash_to_g1(&Bytes::from(id.clone()), &Bytes::from_slice(&env, DOMAIN));
    let key = bls.g1_mul(&point, &scalar(&env, 1234));
    let lock = g2(&env, 1234).to_bytes();
    app.seal(
        &id,
        &author,
        &PRICE,
        &lock,
        &BytesN::from_array(&env, &[1; 32]),
        &helper,
        &FEE,
    );
    World {
        money: TokenClient::new(&env, &token),
        env,
        app,
        helper,
        author,
        id,
        key,
    }
}

impl World {
    /// A buyer whose money is waiting. `b` is their private number.
    fn asks(&self, b: u32) -> Address {
        let buyer = Address::generate(&self.env);
        StellarAssetClient::new(&self.env, &self.money.address).mint(&buyer, &(PRICE + FEE));
        let (check, wrap) = (g2(&self.env, b).to_bytes(), g1(&self.env, b).to_bytes());
        self.app
            .ask(&self.id, &buyer, &check, &wrap, &100, &self.helper, &FEE);
        buyer
    }

    fn wrap(&self, key: &G1, b: u32, r: u32) -> Parcel {
        let bls = self.env.crypto().bls12_381();
        let mask = bls.g1_mul(&g1(&self.env, b), &scalar(&self.env, r));
        Parcel {
            key: bls.g1_add(key, &mask).to_bytes(),
            hint: g1(&self.env, r).to_bytes(),
        }
    }

    fn unwrap(&self, buyer: &Address, b: u32) -> G1 {
        let parcel = self.app.knower(&self.id, buyer).unwrap().parcel;
        let (key, hint) = (parcel.get(0).unwrap(), parcel.get(1).unwrap());
        let bls = self.env.crypto().bls12_381();
        let mask = bls.g1_mul(&G1::from_bytes(hint), &scalar(&self.env, b));
        bls.g1_add(&G1::from_bytes(key), &-mask)
    }
}

#[test]
fn passes_a_secret_from_person_to_person() {
    let w = world();
    assert_eq!(w.money.balance(&w.helper), FEE);

    let anna = w.asks(11);
    assert_eq!(w.money.balance(&w.app.address), PRICE);
    assert_eq!(
        w.app.tell(&w.id, &anna, &w.author, &w.wrap(&w.key, 11, 5)),
        1
    );
    assert_eq!(w.money.balance(&w.author), PRICE);
    let annas_key = w.unwrap(&anna, 11);
    assert_eq!(annas_key.to_bytes(), w.key.to_bytes());

    // Ben hears it from Anna, who only has what she unwrapped.
    let ben = w.asks(22);
    assert_eq!(
        w.app.tell(&w.id, &ben, &anna, &w.wrap(&annas_key, 22, 6)),
        2
    );
    assert_eq!(w.unwrap(&ben, 22).to_bytes(), w.key.to_bytes());
    assert_ne!(w.unwrap(&ben, 11).to_bytes(), w.key.to_bytes());
    assert_eq!(w.money.balance(&w.author), PRICE + PRICE * 9 / 10);
    assert_eq!(w.money.balance(&anna), PRICE / 10);
    assert_eq!(w.money.balance(&w.app.address), 0);
    let knower = w.app.knower(&w.id, &ben).unwrap();
    assert_eq!((knower.number, knower.heard_from), (2, 1));
    assert_eq!(w.app.secret(&w.id).unwrap().known_by, 2);
}

#[test]
fn refuses_wrong_keys_and_strangers() {
    let w = world();
    let anna = w.asks(11);
    let junk = w.wrap(&g1(&w.env, 99), 11, 5);
    let for_someone_else = w.wrap(&w.key, 12, 5);
    let zero = {
        let mut bytes = [0; 96];
        bytes[0] = 0x40;
        BytesN::from_array(&w.env, &bytes)
    };
    let empty = Parcel {
        key: zero.clone(),
        hint: zero,
    };
    for parcel in [junk, for_someone_else, empty] {
        let res = w.app.try_tell(&w.id, &anna, &w.author, &parcel);
        assert_eq!(res, Err(Ok(WhisperError::WrongKey)));
    }
    let good = w.wrap(&w.key, 11, 5);
    let stranger = Address::generate(&w.env);
    for teller in [&stranger, &anna] {
        let res = w.app.try_tell(&w.id, &anna, teller, &good);
        assert_eq!(res, Err(Ok(WhisperError::TellerDoesNotKnow)));
    }
    assert_eq!(w.money.balance(&w.app.address), PRICE);
}

#[test]
fn the_payer_agrees_to_the_helper_and_the_fee() {
    let w = world();
    let buyer = Address::generate(&w.env);
    let (check, wrap) = (g2(&w.env, 11).to_bytes(), g1(&w.env, 11).to_bytes());
    let ask = |fee: i128| {
        w.app
            .try_ask(&w.id, &buyer, &check, &wrap, &100, &w.helper, &fee)
            .is_ok()
    };
    StellarAssetClient::new(&w.env, &w.money.address).mint(&buyer, &PRICE);
    // Without money for the fee, the price stays with the buyer too. A negative fee takes nothing.
    assert!(!ask(FEE));
    assert!(!ask(-1));
    assert_eq!(w.money.balance(&buyer), PRICE);
    assert_eq!(w.money.balance(&w.helper), FEE);

    // Someone who pays the network themselves needs no helper.
    assert!(ask(0));
    let signed = w.env.auths();
    assert_eq!(signed.len(), 1);
    assert_eq!(signed[0].0, buyer);
    assert_eq!(w.money.balance(&buyer), 0);
}

#[test]
fn gives_the_money_back_only_when_the_time_is_up() {
    let w = world();
    let anna = w.asks(11);
    let until = w.app.asked(&w.id, &anna).unwrap().until;
    let parcel = w.wrap(&w.key, 11, 5);

    w.env.ledger().set_sequence_number(until);
    assert_eq!(
        w.app.try_refund(&w.id, &anna),
        Err(Ok(WhisperError::TooEarly))
    );
    w.env.ledger().set_sequence_number(until + 1);
    let late = w.app.try_tell(&w.id, &anna, &w.author, &parcel);
    assert_eq!(late, Err(Ok(WhisperError::TooLate)));
    w.app.refund(&w.id, &anna);
    assert_eq!(w.money.balance(&anna), PRICE);
    assert_eq!(w.money.balance(&w.helper), 2 * FEE);
    assert_eq!(
        w.app.try_refund(&w.id, &anna),
        Err(Ok(WhisperError::NothingAsked))
    );

    // They can try again.
    w.app.ask(
        &w.id,
        &anna,
        &g2(&w.env, 13).to_bytes(),
        &g1(&w.env, 13).to_bytes(),
        &100,
        &w.helper,
        &0,
    );
    w.app.tell(&w.id, &anna, &w.author, &w.wrap(&w.key, 13, 8));
    assert_eq!(
        w.app.try_refund(&w.id, &anna),
        Err(Ok(WhisperError::NothingAsked))
    );
}

#[test]
fn never_charges_twice() {
    let w = world();
    let anna = w.asks(11);
    let ask = |who: &Address, wait: u32| {
        let (check, wrap) = (g2(&w.env, 11).to_bytes(), g1(&w.env, 11).to_bytes());
        w.app
            .try_ask(&w.id, who, &check, &wrap, &wait, &w.helper, &0)
    };
    assert_eq!(ask(&anna, 100), Err(Ok(WhisperError::AlreadyAsked)));
    w.app.tell(&w.id, &anna, &w.author, &w.wrap(&w.key, 11, 5));
    assert_eq!(ask(&anna, 100), Err(Ok(WhisperError::AlreadyKnows)));
    assert_eq!(ask(&w.author, 100), Err(Ok(WhisperError::AlreadyKnows)));
    let ben = Address::generate(&w.env);
    for wait in [0, MIN_WAIT - 1, MAX_WAIT + 1, u32::MAX] {
        assert_eq!(ask(&ben, wait), Err(Ok(WhisperError::BadWait)));
    }
    let again = w
        .app
        .try_tell(&w.id, &anna, &w.author, &w.wrap(&w.key, 11, 5));
    assert_eq!(again, Err(Ok(WhisperError::NothingAsked)));
}

#[test]
fn refuses_bad_seals() {
    let w = world();
    let hash = BytesN::from_array(&w.env, &[1; 32]);
    let seal = |id: u8, price: i128, lock: BytesN<192>| {
        let id = BytesN::from_array(&w.env, &[id; 32]);
        w.app
            .try_seal(&id, &w.author, &price, &lock, &hash, &w.helper, &FEE)
    };
    let lock = g2(&w.env, 3).to_bytes();
    assert_eq!(
        seal(7, PRICE, lock.clone()),
        Err(Ok(WhisperError::AlreadySealed))
    );
    for price in [i128::MIN, -1, 0, TELLER_SHARE - 1] {
        assert_eq!(
            seal(8, price, lock.clone()),
            Err(Ok(WhisperError::BadPrice))
        );
    }
    let mut infinity = [0; 192];
    infinity[0] = 0x40;
    let infinity = BytesN::from_array(&w.env, &infinity);
    assert_eq!(seal(8, PRICE, infinity), Err(Ok(WhisperError::BadLock)));
    // The author has no money left for a second fee, so nothing is saved.
    assert!(seal(8, PRICE, lock).is_err());
    assert!(w
        .app
        .secret(&BytesN::from_array(&w.env, &[8; 32]))
        .is_none());
}

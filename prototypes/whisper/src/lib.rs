#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::bls12_381::{Bls12381G1Affine as G1, Bls12381G2Affine as G2},
    token, vec, Address, Bytes, BytesN, Env, IntoVal,
};

const DST: &[u8] = b"INK402-WHISPER-V1_BLS12381G1_XMD:SHA-256_SSWU_RO_";

#[contracttype]
#[derive(Clone)]
pub struct Sealed {
    pub author: Address,
    pub token: Address,
    pub price: i128,
    pub lock: BytesN<192>,     // s * G2
    pub text_hash: BytesN<32>, // hash of the scrambled text
    pub known_by: u32,
}
#[contracttype]
pub enum Key {
    Secret(BytesN<32>),
    Knows(BytesN<32>, Address),
    MinusG2,
}
#[contracterror]
#[derive(Copy, Clone)]
#[repr(u32)]
pub enum Error { Taken = 1, AlreadyKnows = 2, TellerDoesNotKnow = 3, WrongKey = 4 }

#[contractevent]
pub struct Whisper {
    #[topic] pub id: BytesN<32>,
    #[topic] pub buyer: Address,
    pub teller: Address,
    pub number: u32,
    pub parcel: BytesN<96>,
    pub hint: BytesN<96>,
}

#[contract]
pub struct WhisperContract;

#[contractimpl]
impl WhisperContract {
    pub fn __constructor(env: Env, minus_g2: BytesN<192>) {
        env.storage().instance().set(&Key::MinusG2, &minus_g2);
    }
    pub fn seal(env: Env, id: BytesN<32>, author: Address, token: Address, price: i128,
                lock: BytesN<192>, text_hash: BytesN<32>) -> Result<(), Error> {
        author.require_auth();
        let k = Key::Secret(id.clone());
        if env.storage().persistent().has(&k) { return Err(Error::Taken); }
        assert!(price > 0);
        assert!(env.crypto().bls12_381().g2_is_in_subgroup(&G2::from_bytes(lock.clone())));
        env.storage().persistent().set(&k, &Sealed { author: author.clone(), token, price, lock, text_hash, known_by: 0 });
        env.storage().persistent().set(&Key::Knows(id, author), &0u32);
        Ok(())
    }
    /// The buyer agreed to (id, buyer_key, price) earlier. They don't know who will tell them.
    pub fn whisper(env: Env, id: BytesN<32>, buyer: Address, buyer_key: BytesN<192>, price: i128,
                   teller: Address, parcel: BytesN<96>, hint: BytesN<96>) -> Result<u32, Error> {
        teller.require_auth();
        buyer.require_auth_for_args((id.clone(), buyer_key.clone(), price).into_val(&env));
        let db = env.storage().persistent();
        let mut s: Sealed = db.get(&Key::Secret(id.clone())).unwrap();
        assert!(price == s.price);
        if !db.has(&Key::Knows(id.clone(), teller.clone())) { return Err(Error::TellerDoesNotKnow); }
        if db.has(&Key::Knows(id.clone(), buyer.clone())) { return Err(Error::AlreadyKnows); }

        // e(parcel, G2) == e(H(id), lock) * e(hint, buyer_key)
        let bls = env.crypto().bls12_381();
        let msg = Bytes::from(id.clone());
        let h = bls.hash_to_g1(&msg, &Bytes::from_slice(&env, DST));
        let minus_g2: BytesN<192> = env.storage().instance().get(&Key::MinusG2).unwrap();
        let ok = bls.pairing_check(
            vec![&env, G1::from_bytes(parcel.clone()), h, G1::from_bytes(hint.clone())],
            vec![&env, G2::from_bytes(minus_g2), G2::from_bytes(s.lock.clone()), G2::from_bytes(buyer_key)],
        );
        if !ok { return Err(Error::WrongKey); }

        let t = token::Client::new(&env, &s.token);
        let me = env.current_contract_address();
        t.transfer(&buyer, &me, &price);
        let tip = if teller == s.author { 0 } else { price / 10 };
        t.transfer(&me, &s.author, &(price - tip));
        if tip > 0 { t.transfer(&me, &teller, &tip); }

        s.known_by += 1;
        db.set(&Key::Secret(id.clone()), &s);
        db.set(&Key::Knows(id.clone(), buyer.clone()), &s.known_by);
        Whisper { id, buyer, teller, number: s.known_by, parcel, hint }.publish(&env);
        Ok(s.known_by)
    }
}

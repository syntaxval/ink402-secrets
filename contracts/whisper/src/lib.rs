//! The whisper lock. Only people who know a secret can pass its key on, and they are paid for it.
//!
//! 1. `seal`: the author publishes a lock. The lock can check the key to
//!    the secret but can't produce it.
//! 2. `ask`: a buyer pays the price into this contract and says how to wrap the key for them.
//! 3. `tell`: someone who knows the secret sends the wrapped key. The contract checks that the
//!    right key is inside, then pays the author and the teller.
//! 4. `refund`: if nobody told them in time, the buyer gets the money back.
//!
//! The buyer pays before the key is sent because a wrapped key can be read as soon as it leaves
//! the teller's browser. If the payment could still fail then, the buyer would get it for free.
//!
//! Nobody owns this contract. It has no admin, no upgrade and no way to take the money out.
//!
//! Someone has to pay Stellar's network fees. Authors and buyers can sign a small fee for whoever
//! does that for them. The contract doesn't set it, and it is zero for people who pay themselves.
//! `docs/whisper-lock.md` explains the mathematics.
#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::bls12_381::{Bls12381G1Affine as G1, Bls12381G2Affine as G2},
    token, vec, Address, Bytes, BytesN, Env, Vec,
};

/// Keeps keys made for this contract apart from any other use of the same curve.
const DOMAIN: &[u8] = b"INK402-WHISPER-V1_BLS12381G1_XMD:SHA-256_SSWU_RO_";

/// Whoever tells a secret gets one tenth of the price, unless they wrote it.
const TELLER_SHARE: i128 = 10;

/// How long a buyer's money may wait, in ledgers of about 5 seconds: 2.5 minutes to 7 days.
const MIN_WAIT: u32 = 30;
const MAX_WAIT: u32 = 120_960;

/// Keep entries for at least about 30 days after their last use. Stellar archives them after
/// that, and they can be restored. Stellar has its own minimum, 120 days on the main network.
const KEEP_FOR: u32 = 518_400;

/// The standard G2 generator, negated.
const MINUS_G2: [u8; 192] = [
    0x13, 0xe0, 0x2b, 0x60, 0x52, 0x71, 0x9f, 0x60, 0x7d, 0xac, 0xd3, 0xa0, 0x88, 0x27, 0x4f, 0x65,
    0x59, 0x6b, 0xd0, 0xd0, 0x99, 0x20, 0xb6, 0x1a, 0xb5, 0xda, 0x61, 0xbb, 0xdc, 0x7f, 0x50, 0x49,
    0x33, 0x4c, 0xf1, 0x12, 0x13, 0x94, 0x5d, 0x57, 0xe5, 0xac, 0x7d, 0x05, 0x5d, 0x04, 0x2b, 0x7e,
    0x02, 0x4a, 0xa2, 0xb2, 0xf0, 0x8f, 0x0a, 0x91, 0x26, 0x08, 0x05, 0x27, 0x2d, 0xc5, 0x10, 0x51,
    0xc6, 0xe4, 0x7a, 0xd4, 0xfa, 0x40, 0x3b, 0x02, 0xb4, 0x51, 0x0b, 0x64, 0x7a, 0xe3, 0xd1, 0x77,
    0x0b, 0xac, 0x03, 0x26, 0xa8, 0x05, 0xbb, 0xef, 0xd4, 0x80, 0x56, 0xc8, 0xc1, 0x21, 0xbd, 0xb8,
    0x13, 0xfa, 0x4d, 0x4a, 0x0a, 0xd8, 0xb1, 0xce, 0x18, 0x6e, 0xd5, 0x06, 0x17, 0x89, 0x21, 0x3d,
    0x99, 0x39, 0x23, 0x06, 0x6d, 0xdd, 0xaf, 0x10, 0x40, 0xbc, 0x3f, 0xf5, 0x9f, 0x82, 0x5c, 0x78,
    0xdf, 0x74, 0xf2, 0xd7, 0x54, 0x67, 0xe2, 0x5e, 0x0f, 0x55, 0xf8, 0xa0, 0x0f, 0xa0, 0x30, 0xed,
    0x0d, 0x1b, 0x3c, 0xc2, 0xc7, 0x02, 0x78, 0x88, 0xbe, 0x51, 0xd9, 0xef, 0x69, 0x1d, 0x77, 0xbc,
    0xb6, 0x79, 0xaf, 0xda, 0x66, 0xc7, 0x3f, 0x17, 0xf9, 0xee, 0x38, 0x37, 0xa5, 0x50, 0x24, 0xf7,
    0x8c, 0x71, 0x36, 0x32, 0x75, 0xa7, 0x5d, 0x75, 0xd8, 0x6b, 0xab, 0x79, 0xf7, 0x47, 0x82, 0xaa,
];

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Secret {
    pub author: Address,
    pub price: i128,
    /// s * G2, where s * H(id) is the key.
    pub lock: BytesN<192>,
    /// SHA-256 of the scrambled text, so nobody can swap it.
    pub text_hash: BytesN<32>,
    /// How many people paid to know it.
    pub known_by: u32,
}

/// A buyer whose money is waiting in this contract.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Ask {
    /// b * G2. The contract uses it to check the wrapped key.
    pub check_key: BytesN<192>,
    /// b * G1. The teller uses it to wrap the key.
    pub wrap_key: BytesN<96>,
    /// Paid by the buyer, held until `until`.
    pub paid: i128,
    /// The last ledger in which someone can tell them.
    pub until: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Knower {
    /// 0 for the author, 1 for the first buyer.
    pub number: u32,
    pub heard_from: u32,
    /// The wrapped key and its hint, so the buyer can always read them from Stellar again.
    /// Empty for the author.
    pub parcel: Vec<BytesN<96>>,
}

/// Someone's place in the chain. Asking and knowing share one entry, because Stellar charges rent
/// for a new entry but hardly anything for a change. This way the teller pays almost nothing.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum Person {
    Asks(Ask),
    Knows(Knower),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Parcel {
    pub key: BytesN<96>,
    pub hint: BytesN<96>,
}

#[contracttype]
pub enum DataKey {
    Token,
    Secret(BytesN<32>),
    Person(BytesN<32>, Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum WhisperError {
    AlreadySealed = 1,
    NoSuchSecret = 2,
    BadPrice = 3,
    BadLock = 4,
    AlreadyKnows = 5,
    AlreadyAsked = 6,
    BadWait = 7,
    NothingAsked = 8,
    TooLate = 9,
    TooEarly = 10,
    TellerDoesNotKnow = 11,
    WrongKey = 12,
}

#[contractevent]
pub struct Sealed {
    #[topic]
    pub id: BytesN<32>,
    pub author: Address,
    pub price: i128,
}

#[contractevent]
pub struct Asked {
    #[topic]
    pub id: BytesN<32>,
    #[topic]
    pub buyer: Address,
    pub until: u32,
}

#[contractevent]
pub struct Told {
    #[topic]
    pub id: BytesN<32>,
    #[topic]
    pub buyer: Address,
    pub teller: Address,
    pub number: u32,
    pub heard_from: u32,
}

#[contractevent]
pub struct Refunded {
    #[topic]
    pub id: BytesN<32>,
    #[topic]
    pub buyer: Address,
}

#[contract]
pub struct Ink402Whisper;

#[contractimpl]
impl Ink402Whisper {
    /// The money it works with. This can never change. A new version is a new contract.
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().extend_ttl(KEEP_FOR / 2, KEEP_FOR);
    }

    pub fn seal(
        env: Env,
        id: BytesN<32>,
        author: Address,
        price: i128,
        lock: BytesN<192>,
        text_hash: BytesN<32>,
        helper: Address,
        fee: i128,
    ) -> Result<(), WhisperError> {
        author.require_auth();
        if env.storage().persistent().has(&DataKey::Secret(id.clone())) {
            return Err(WhisperError::AlreadySealed);
        }
        if price < TELLER_SHARE {
            return Err(WhisperError::BadPrice);
        }
        // The point at infinity would make the key public.
        let point = G2::from_bytes(lock.clone());
        if lock.get(0).unwrap_or(0) & 0x40 != 0
            || !env.crypto().bls12_381().g2_is_in_subgroup(&point)
        {
            return Err(WhisperError::BadLock);
        }

        let secret = Secret {
            author: author.clone(),
            price,
            lock,
            text_hash,
            known_by: 0,
        };
        save(&env, &DataKey::Secret(id.clone()), &secret);
        let writer = Knower {
            number: 0,
            heard_from: 0,
            parcel: vec![&env],
        };
        let key = DataKey::Person(id.clone(), author.clone());
        save(&env, &key, &Person::Knows(writer));
        pay_helper(&money(&env), &author, &helper, fee);
        Sealed { id, author, price }.publish(&env);
        Ok(())
    }

    /// Pay the price into the contract. Returns the last ledger in which someone can answer. The
    /// price comes back if nobody does. The helper's fee doesn't, because the network fee is spent.
    /// It can't be cancelled early: a buyer who has seen the wrapped key could take the money
    /// back before the answer arrives.
    pub fn ask(
        env: Env,
        id: BytesN<32>,
        buyer: Address,
        check_key: BytesN<192>,
        wrap_key: BytesN<96>,
        wait: u32,
        helper: Address,
        fee: i128,
    ) -> Result<u32, WhisperError> {
        buyer.require_auth();
        let secret = load_secret(&env, &id)?;
        match load_person(&env, &id, &buyer) {
            Some(Person::Knows(_)) => return Err(WhisperError::AlreadyKnows),
            Some(Person::Asks(_)) => return Err(WhisperError::AlreadyAsked),
            None => {}
        }
        if !(MIN_WAIT..=MAX_WAIT).contains(&wait) {
            return Err(WhisperError::BadWait);
        }
        let until = env.ledger().sequence() + wait;
        let ask = Ask {
            check_key,
            wrap_key,
            paid: secret.price,
            until,
        };
        let key = DataKey::Person(id.clone(), buyer.clone());
        save(&env, &key, &Person::Asks(ask));
        let money = money(&env);
        money.transfer(&buyer, env.current_contract_address(), &secret.price);
        pay_helper(&money, &buyer, &helper, fee);
        Asked { id, buyer, until }.publish(&env);
        Ok(until)
    }

    /// Hand the wrapped key to a waiting buyer. Returns the buyer's number. The teller doesn't sign,
    /// because only someone who knows the key can wrap it. Naming another teller only pays them.
    pub fn tell(
        env: Env,
        id: BytesN<32>,
        buyer: Address,
        teller: Address,
        parcel: Parcel,
    ) -> Result<u32, WhisperError> {
        let Some(Person::Knows(from)) = load_person(&env, &id, &teller) else {
            return Err(WhisperError::TellerDoesNotKnow);
        };
        let mut secret = load_secret(&env, &id)?;
        let Some(Person::Asks(ask)) = load_person(&env, &id, &buyer) else {
            return Err(WhisperError::NothingAsked);
        };
        if env.ledger().sequence() > ask.until {
            return Err(WhisperError::TooLate);
        }
        if !opens(&env, &id, &secret.lock, &ask.check_key, &parcel) {
            return Err(WhisperError::WrongKey);
        }

        secret.known_by += 1;
        let number = secret.known_by;
        let heard_from = from.number;
        save(&env, &DataKey::Secret(id.clone()), &secret);
        let knower = Knower {
            number,
            heard_from,
            parcel: vec![&env, parcel.key, parcel.hint],
        };
        let key = DataKey::Person(id.clone(), buyer.clone());
        save(&env, &key, &Person::Knows(knower));

        let money = money(&env);
        let me = env.current_contract_address();
        let tip = if teller == secret.author {
            0
        } else {
            ask.paid / TELLER_SHARE
        };
        money.transfer(&me, &secret.author, &(ask.paid - tip));
        if tip > 0 {
            money.transfer(&me, &teller, &tip);
        }
        Told {
            id,
            buyer,
            teller,
            number,
            heard_from,
        }
        .publish(&env);
        Ok(number)
    }

    /// Give the money back once the time is up. Anyone can call this. It only pays the buyer.
    pub fn refund(env: Env, id: BytesN<32>, buyer: Address) -> Result<(), WhisperError> {
        let Some(Person::Asks(ask)) = load_person(&env, &id, &buyer) else {
            return Err(WhisperError::NothingAsked);
        };
        if env.ledger().sequence() <= ask.until {
            return Err(WhisperError::TooEarly);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::Person(id.clone(), buyer.clone()));
        money(&env).transfer(&env.current_contract_address(), &buyer, &ask.paid);
        Refunded { id, buyer }.publish(&env);
        Ok(())
    }

    pub fn secret(env: Env, id: BytesN<32>) -> Option<Secret> {
        env.storage().persistent().get(&DataKey::Secret(id))
    }

    pub fn asked(env: Env, id: BytesN<32>, buyer: Address) -> Option<Ask> {
        match load_person(&env, &id, &buyer) {
            Some(Person::Asks(ask)) => Some(ask),
            _ => None,
        }
    }

    pub fn knower(env: Env, id: BytesN<32>, who: Address) -> Option<Knower> {
        match load_person(&env, &id, &who) {
            Some(Person::Knows(knower)) => Some(knower),
            _ => None,
        }
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }
}

/// e(parcel, G2) == e(H(id), lock) * e(hint, check_key)
fn opens(
    env: &Env,
    id: &BytesN<32>,
    lock: &BytesN<192>,
    check_key: &BytesN<192>,
    parcel: &Parcel,
) -> bool {
    let bls = env.crypto().bls12_381();
    let point = bls.hash_to_g1(&Bytes::from(id.clone()), &Bytes::from_slice(env, DOMAIN));
    bls.pairing_check(
        vec![
            env,
            G1::from_bytes(parcel.key.clone()),
            point,
            G1::from_bytes(parcel.hint.clone()),
        ],
        vec![
            env,
            G2::from_array(env, &MINUS_G2),
            G2::from_bytes(lock.clone()),
            G2::from_bytes(check_key.clone()),
        ],
    )
}

fn money(env: &Env) -> token::Client<'_> {
    // Only the contract's own storage. The server's operator pays for the code, because it would
    // cost one person much more than their fee.
    env.deployer().extend_ttl_for_contract_instance(
        env.current_contract_address(),
        KEEP_FOR / 2,
        KEEP_FOR,
    );
    let token = env.storage().instance().get(&DataKey::Token).unwrap();
    token::Client::new(env, &token)
}

/// The payer signed both the helper and the fee.
fn pay_helper(money: &token::Client, payer: &Address, helper: &Address, fee: i128) {
    if fee != 0 {
        money.transfer(payer, helper, &fee);
    }
}

fn load_secret(env: &Env, id: &BytesN<32>) -> Result<Secret, WhisperError> {
    env.storage()
        .persistent()
        .get(&DataKey::Secret(id.clone()))
        .ok_or(WhisperError::NoSuchSecret)
}

fn load_person(env: &Env, id: &BytesN<32>, who: &Address) -> Option<Person> {
    env.storage()
        .persistent()
        .get(&DataKey::Person(id.clone(), who.clone()))
}

fn save<T>(env: &Env, key: &DataKey, value: &T)
where
    T: soroban_sdk::IntoVal<Env, soroban_sdk::Val>,
{
    env.storage().persistent().set(key, value);
    env.storage()
        .persistent()
        .extend_ttl(key, KEEP_FOR / 2, KEEP_FOR);
}

#[cfg(test)]
mod test;

#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    panic_with_error, Bytes, BytesN, Env, Map, String, Vec,
};

const INSTANCE_TTL_THRESHOLD: u32 = 518_400;
const INSTANCE_TTL_BUMP: u32 = 1_036_800;
const MAX_SIGNERS: u32 = 16;

const BASE64URL_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AccountError {
    InvalidPublicKey = 1,
    InvalidAuthenticatorData = 2,
    UserNotPresent = 3,
    ChallengeMismatch = 4,
    ClientDataTooLarge = 5,
    SignerNotFound = 6,
    SignerAlreadyExists = 7,
    CannotRemoveLastSigner = 8,
    WrongSignerKind = 9,
    EmptySignerId = 10,
    TooManySigners = 11,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Signers,
    PrimaryCredentialId,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SignerKey {
    /// Uncompressed 65-byte secp256r1 WebAuthn public key (0x04 || x || y).
    WebAuthn(BytesN<65>),
    /// 32-byte Ed25519 public key (used for printable Emergency Recovery Cards).
    Ed25519(BytesN<32>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerRecord {
    pub signer_id: Bytes,
    pub key: SignerKey,
    pub label: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WebAuthnSigData {
    /// Raw WebAuthn authenticatorData bytes (>= 37 bytes).
    pub authenticator_data: Bytes,
    /// Raw UTF-8 WebAuthn clientDataJSON bytes.
    pub client_data_json: Bytes,
    /// WebAuthn credential ID bytes identifying which registered passkey signed.
    pub credential_id: Bytes,
    /// Low-S normalized 64-byte raw secp256r1 signature (r || s).
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Ed25519SigData {
    /// Signer ID identifying which registered Ed25519 recovery key signed.
    pub signer_id: Bytes,
    /// 64-byte Ed25519 signature over the 32-byte Soroban signature_payload.
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AccountSignature {
    Ed25519(Ed25519SigData),
    WebAuthn(WebAuthnSigData),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PasskeyAccountInfo {
    pub public_key: BytesN<65>,
    pub credential_id: Bytes,
}

/// Encode a 32-byte Soroban signature payload into 43 unpadded base64url ASCII bytes.
fn encode_base64url_32(input: &[u8; 32]) -> [u8; 43] {
    let mut out = [0u8; 43];
    let mut i = 0;
    let mut o = 0;
    while i < 30 {
        let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8) | (input[i + 2] as u32);
        out[o] = BASE64URL_ALPHABET[((n >> 18) & 0x3f) as usize];
        out[o + 1] = BASE64URL_ALPHABET[((n >> 12) & 0x3f) as usize];
        out[o + 2] = BASE64URL_ALPHABET[((n >> 6) & 0x3f) as usize];
        out[o + 3] = BASE64URL_ALPHABET[(n & 0x3f) as usize];
        i += 3;
        o += 4;
    }
    // Remaining 2 bytes (indices 30, 31) -> 3 base64url chars
    let n = ((input[30] as u32) << 16) | ((input[31] as u32) << 8);
    out[40] = BASE64URL_ALPHABET[((n >> 18) & 0x3f) as usize];
    out[41] = BASE64URL_ALPHABET[((n >> 12) & 0x3f) as usize];
    out[42] = BASE64URL_ALPHABET[((n >> 6) & 0x3f) as usize];
    out
}

fn bytes_contains(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.len() > haystack.len() {
        return false;
    }
    let mut i = 0;
    let limit = haystack.len() - needle.len();
    while i <= limit {
        let mut matched = true;
        let mut j = 0;
        while j < needle.len() {
            if haystack[i + j] != needle[j] {
                matched = false;
                break;
            }
            j += 1;
        }
        if matched {
            return true;
        }
        i += 1;
    }
    false
}

fn load_signers(env: &Env) -> Map<Bytes, SignerRecord> {
    env.storage()
        .instance()
        .get(&DataKey::Signers)
        .unwrap_or_else(|| Map::new(env))
}

/// Pay for this wallet's own storage. The code is shared by every wallet, and whoever runs the
/// server pays for that. `instance().extend_ttl` would charge a wallet for the code too.
fn keep_alive(env: &Env) {
    env.deployer().extend_ttl_for_contract_instance(
        env.current_contract_address(),
        INSTANCE_TTL_THRESHOLD,
        INSTANCE_TTL_BUMP,
    );
}

fn insert_signer(env: &Env, signers: &mut Map<Bytes, SignerRecord>, record: SignerRecord) {
    if record.signer_id.is_empty() {
        panic_with_error!(env, AccountError::EmptySignerId);
    }
    if let SignerKey::WebAuthn(ref public_key) = record.key {
        if public_key.get(0) != Some(0x04) {
            panic_with_error!(env, AccountError::InvalidPublicKey);
        }
    }
    if signers.contains_key(record.signer_id.clone()) {
        panic_with_error!(env, AccountError::SignerAlreadyExists);
    }
    if signers.len() >= MAX_SIGNERS {
        panic_with_error!(env, AccountError::TooManySigners);
    }
    signers.set(record.signer_id.clone(), record);
}

#[contract]
pub struct PasskeyAccount;

#[contractimpl]
impl PasskeyAccount {
    /// Open the wallet with everyone who may sign for it: a passkey, a recovery key, or both.
    pub fn __constructor(env: Env, signers: Vec<SignerRecord>) {
        if signers.is_empty() {
            panic_with_error!(&env, AccountError::SignerNotFound);
        }
        let mut saved = Map::new(&env);
        let mut primary: Option<Bytes> = None;
        for record in signers.iter() {
            if primary.is_none() && matches!(record.key, SignerKey::WebAuthn(_)) {
                primary = Some(record.signer_id.clone());
            }
            insert_signer(&env, &mut saved, record);
        }

        let storage = env.storage().instance();
        storage.set(&DataKey::Signers, &saved);
        if let Some(id) = primary {
            storage.set(&DataKey::PrimaryCredentialId, &id);
        }
        keep_alive(&env);
    }

    /// Add a new WebAuthn passkey (e.g. phone, YubiKey) or Ed25519 Emergency Recovery Key.
    /// Must be authorized by an existing registered signer on this smart account.
    pub fn add_signer(env: Env, signer_id: Bytes, key: SignerKey, label: String) {
        env.current_contract_address().require_auth();

        let mut signers = load_signers(&env);
        let record = SignerRecord {
            signer_id,
            key,
            label,
        };
        insert_signer(&env, &mut signers, record);

        let storage = env.storage().instance();
        storage.set(&DataKey::Signers, &signers);
        keep_alive(&env);
    }

    /// Revoke a lost or compromised device passkey / recovery key.
    /// Refuses to remove the last remaining signer to prevent permanent lockout.
    pub fn remove_signer(env: Env, signer_id: Bytes) {
        env.current_contract_address().require_auth();

        let mut signers = load_signers(&env);
        if !signers.contains_key(signer_id.clone()) {
            panic_with_error!(&env, AccountError::SignerNotFound);
        }
        if signers.len() <= 1 {
            panic_with_error!(&env, AccountError::CannotRemoveLastSigner);
        }

        signers.remove(signer_id.clone());

        let storage = env.storage().instance();
        storage.set(&DataKey::Signers, &signers);

        // If the primary credential was removed, promote the first remaining WebAuthn signer
        let primary: Option<Bytes> = storage.get(&DataKey::PrimaryCredentialId);
        if primary.as_ref() == Some(&signer_id) {
            let mut next_primary: Option<Bytes> = None;
            for (id, rec) in signers.iter() {
                if matches!(rec.key, SignerKey::WebAuthn(_)) {
                    next_primary = Some(id);
                    break;
                }
            }
            if let Some(id) = next_primary {
                storage.set(&DataKey::PrimaryCredentialId, &id);
            } else {
                storage.remove(&DataKey::PrimaryCredentialId);
            }
        }

        keep_alive(&env);
    }

    /// Return all registered signers (devices + recovery keys) on this smart account.
    pub fn list_signers(env: Env) -> Vec<SignerRecord> {
        let signers = load_signers(&env);
        let mut out = Vec::new(&env);
        for (_, record) in signers.iter() {
            out.push_back(record);
        }
        out
    }

    /// Return total number of registered signers.
    pub fn signer_count(env: Env) -> u32 {
        load_signers(&env).len()
    }

    /// Backwards-compatible accessor returning the primary WebAuthn passkey.
    pub fn get_info(env: Env) -> PasskeyAccountInfo {
        let storage = env.storage().instance();
        let signers = load_signers(&env);

        if let Some(primary_id) = storage.get::<DataKey, Bytes>(&DataKey::PrimaryCredentialId) {
            if let Some(rec) = signers.get(primary_id) {
                if let SignerKey::WebAuthn(public_key) = rec.key {
                    return PasskeyAccountInfo {
                        public_key,
                        credential_id: rec.signer_id,
                    };
                }
            }
        }

        for (_, rec) in signers.iter() {
            if let SignerKey::WebAuthn(public_key) = rec.key {
                return PasskeyAccountInfo {
                    public_key,
                    credential_id: rec.signer_id,
                };
            }
        }

        panic_with_error!(&env, AccountError::SignerNotFound);
    }
}

#[contractimpl]
impl CustomAccountInterface for PasskeyAccount {
    type Signature = AccountSignature;
    type Error = AccountError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: AccountSignature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), AccountError> {
        let signers = load_signers(&env);

        match signature {
            AccountSignature::WebAuthn(sig) => {
                // 1. O(1) lookup of the signing passkey by credential_id
                let record = signers
                    .get(sig.credential_id)
                    .ok_or(AccountError::SignerNotFound)?;
                let public_key = match record.key {
                    SignerKey::WebAuthn(pk) => pk,
                    SignerKey::Ed25519(_) => return Err(AccountError::WrongSignerKind),
                };

                // 2. Validate WebAuthn authenticatorData length & User Present (UP) flag
                if sig.authenticator_data.len() < 37 {
                    return Err(AccountError::InvalidAuthenticatorData);
                }
                let flags = sig
                    .authenticator_data
                    .get(32)
                    .ok_or(AccountError::InvalidAuthenticatorData)?;
                if (flags & 0x01) == 0 {
                    return Err(AccountError::UserNotPresent);
                }

                // 3. Verify clientDataJSON binds this exact Soroban signature_payload as base64url challenge
                let client_len = sig.client_data_json.len() as usize;
                if client_len > 1024 {
                    return Err(AccountError::ClientDataTooLarge);
                }
                let mut client_buf = [0u8; 1024];
                sig.client_data_json
                    .copy_into_slice(&mut client_buf[..client_len]);

                let payload_bytes = signature_payload.to_array();
                let challenge_b64 = encode_base64url_32(&payload_bytes);

                // Expect `"challenge":"<43-char-b64url>"` (13 prefix + 43 challenge + 1 closing quote = 57 bytes)
                let mut expected = [0u8; 57];
                expected[..13].copy_from_slice(b"\"challenge\":\"");
                expected[13..56].copy_from_slice(&challenge_b64);
                expected[56] = b'"';

                if !bytes_contains(&client_buf[..client_len], &expected) {
                    return Err(AccountError::ChallengeMismatch);
                }

                // 4. Verify secp256r1 signature over sha256(authenticator_data || sha256(client_data_json))
                let client_data_hash = env.crypto().sha256(&sig.client_data_json);
                let mut signed_data = sig.authenticator_data.clone();
                signed_data.extend_from_array(&client_data_hash.to_array());
                let message_hash = env.crypto().sha256(&signed_data);

                env.crypto()
                    .secp256r1_verify(&public_key, &message_hash, &sig.signature);
            }
            AccountSignature::Ed25519(sig) => {
                // 1. O(1) lookup of the Ed25519 emergency recovery signer
                let record = signers
                    .get(sig.signer_id)
                    .ok_or(AccountError::SignerNotFound)?;
                let public_key = match record.key {
                    SignerKey::Ed25519(pk) => pk,
                    SignerKey::WebAuthn(_) => return Err(AccountError::WrongSignerKind),
                };

                // 2. Verify Ed25519 signature directly over the 32-byte signature_payload
                let payload_bytes = Bytes::from_array(&env, &signature_payload.to_array());
                env.crypto()
                    .ed25519_verify(&public_key, &payload_bytes, &sig.signature);
            }
        }

        keep_alive(&env);
        Ok(())
    }
}

#[cfg(test)]
mod test;

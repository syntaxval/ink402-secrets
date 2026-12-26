#![cfg(test)]

extern crate std;

use super::*;
use ed25519_dalek::{Signer as Ed25519Signer, SigningKey as Ed25519SigningKey};
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use soroban_sdk::{auth::Context, crypto::Hash, Address, Bytes, BytesN, Env, String, Vec};

fn make_p256_key(seed: u8) -> (SigningKey, [u8; 65]) {
    let secret = [seed; 32];
    let signing_key = SigningKey::from_bytes(&secret.into()).expect("valid p256 secret");
    let verifying_key = signing_key.verifying_key();
    let encoded_point = verifying_key.to_encoded_point(false);
    let mut pub_bytes = [0u8; 65];
    pub_bytes.copy_from_slice(encoded_point.as_bytes());
    (signing_key, pub_bytes)
}

fn build_webauthn_sig(
    env: &Env,
    signing_key: &SigningKey,
    credential_id: &[u8],
    payload: &Hash<32>,
    flags: u8,
) -> AccountSignature {
    let mut auth_data = [0u8; 37];
    auth_data[32] = flags; // bit 0 = User Present (UP)
    let authenticator_data = Bytes::from_slice(env, &auth_data);

    let challenge_b64 = encode_base64url_32(&payload.to_array());
    let mut client_json = std::vec::Vec::new();
    client_json.extend_from_slice(b"{\"type\":\"webauthn.get\",\"challenge\":\"");
    client_json.extend_from_slice(&challenge_b64);
    client_json.extend_from_slice(b"\",\"origin\":\"http://localhost:5173\"}");
    let client_data_json = Bytes::from_slice(env, &client_json);

    let client_data_hash = env.crypto().sha256(&client_data_json);
    let mut signed_data = authenticator_data.clone();
    signed_data.extend_from_array(&client_data_hash.to_array());
    let message_hash = env.crypto().sha256(&signed_data);

    let raw_sig: Signature = signing_key
        .sign_prehash(&message_hash.to_array())
        .expect("p256 prehash sign");
    let normalized = raw_sig.normalize_s().unwrap_or(raw_sig);
    let sig_bytes: [u8; 64] = normalized.to_bytes().into();

    AccountSignature::WebAuthn(WebAuthnSigData {
        authenticator_data,
        client_data_json,
        credential_id: Bytes::from_slice(env, credential_id),
        signature: BytesN::from_array(env, &sig_bytes),
    })
}

fn setup_account(env: &Env) -> (SigningKey, Address) {
    let (signing_key, pub_bytes) = make_p256_key(0x42);
    let public_key = BytesN::from_array(env, &pub_bytes);
    let signers = soroban_sdk::vec![
        env,
        SignerRecord {
            signer_id: Bytes::from_slice(env, b"cred-mac-001"),
            key: SignerKey::WebAuthn(public_key),
            label: String::from_str(env, "passkey"),
        }
    ];
    let contract_id = env.register(PasskeyAccount, (signers,));

    (signing_key, contract_id)
}

#[test]
fn verifies_valid_webauthn_secp256r1_signature() {
    let env = Env::default();
    let (signing_key, contract_id) = setup_account(&env);

    let payload = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"auth-entry-1"));
    let sig = build_webauthn_sig(&env, &signing_key, b"cred-mac-001", &payload, 0x05);
    let contexts = Vec::<Context>::new(&env);

    let res = env.as_contract(&contract_id, || {
        PasskeyAccount::__check_auth(env.clone(), payload, sig, contexts)
    });
    assert_eq!(res, Ok(()));
}

#[test]
fn rejects_missing_user_present_flag() {
    let env = Env::default();
    let (signing_key, contract_id) = setup_account(&env);

    let payload = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"auth-entry-1"));
    let sig = build_webauthn_sig(&env, &signing_key, b"cred-mac-001", &payload, 0x00);
    let contexts = Vec::<Context>::new(&env);

    let res = env.as_contract(&contract_id, || {
        PasskeyAccount::__check_auth(env.clone(), payload, sig, contexts)
    });
    assert_eq!(res, Err(AccountError::UserNotPresent));
}

#[test]
fn rejects_mismatched_challenge_payload() {
    let env = Env::default();
    let (signing_key, contract_id) = setup_account(&env);

    let signed_payload = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"auth-entry-a"));
    let other_payload = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"auth-entry-b"));
    let sig = build_webauthn_sig(&env, &signing_key, b"cred-mac-001", &signed_payload, 0x05);
    let contexts = Vec::<Context>::new(&env);

    let res = env.as_contract(&contract_id, || {
        PasskeyAccount::__check_auth(env.clone(), other_payload, sig, contexts)
    });
    assert_eq!(res, Err(AccountError::ChallengeMismatch));
}

#[test]
fn supports_adding_and_revoking_multiple_device_passkeys() {
    let env = Env::default();
    env.mock_all_auths();

    let (mac_key, contract_id) = setup_account(&env);
    let client = PasskeyAccountClient::new(&env, &contract_id);
    assert_eq!(client.signer_count(), 1);

    // Register a second passkey (e.g. iPhone Face ID)
    let (phone_key, phone_pub_bytes) = make_p256_key(0x77);
    let phone_cred_id = Bytes::from_slice(&env, b"cred-iphone-002");
    client.add_signer(
        &phone_cred_id,
        &SignerKey::WebAuthn(BytesN::from_array(&env, &phone_pub_bytes)),
        &String::from_str(&env, "iPhone 16 Pro"),
    );

    assert_eq!(client.signer_count(), 2);
    assert_eq!(client.list_signers().len(), 2);

    // Both Mac and iPhone can independently authorize transactions
    let payload = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"unlock-drop-42"));
    let mac_sig = build_webauthn_sig(&env, &mac_key, b"cred-mac-001", &payload, 0x05);
    let phone_sig = build_webauthn_sig(&env, &phone_key, b"cred-iphone-002", &payload, 0x05);

    let mac_res = env.as_contract(&contract_id, || {
        PasskeyAccount::__check_auth(env.clone(), payload.clone(), mac_sig, Vec::new(&env))
    });
    let phone_res = env.as_contract(&contract_id, || {
        PasskeyAccount::__check_auth(env.clone(), payload.clone(), phone_sig, Vec::new(&env))
    });
    assert_eq!(mac_res, Ok(()));
    assert_eq!(phone_res, Ok(()));

    // Lost iPhone? Revoke it from Mac
    client.remove_signer(&phone_cred_id);
    assert_eq!(client.signer_count(), 1);

    // Revoked iPhone can no longer sign
    let revoked_sig = build_webauthn_sig(&env, &phone_key, b"cred-iphone-002", &payload, 0x05);
    let revoked_res = env.as_contract(&contract_id, || {
        PasskeyAccount::__check_auth(env.clone(), payload, revoked_sig, Vec::new(&env))
    });
    assert_eq!(revoked_res, Err(AccountError::SignerNotFound));
}

#[test]
#[should_panic(expected = "Error(Contract, #8)")]
fn refuses_removing_last_remaining_signer() {
    let env = Env::default();
    env.mock_all_auths();

    let (_, contract_id) = setup_account(&env);
    let client = PasskeyAccountClient::new(&env, &contract_id);

    // Attempting to remove the sole signer must panic with CannotRemoveLastSigner (8)
    client.remove_signer(&Bytes::from_slice(&env, b"cred-mac-001"));
}

#[test]
fn supports_ed25519_emergency_recovery_key_signer() {
    let env = Env::default();
    env.mock_all_auths();

    let (_, contract_id) = setup_account(&env);
    let client = PasskeyAccountClient::new(&env, &contract_id);

    let recovery_signing_key = Ed25519SigningKey::from_bytes(&[0x99u8; 32]);
    let recovery_pub = recovery_signing_key.verifying_key().to_bytes();
    let recovery_id = Bytes::from_slice(&env, b"recovery-card-001");

    client.add_signer(
        &recovery_id,
        &SignerKey::Ed25519(BytesN::from_array(&env, &recovery_pub)),
        &String::from_str(&env, "Emergency Recovery Card"),
    );

    let payload = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"recover-wallet"));
    let raw_sig = recovery_signing_key.sign(&payload.to_array()).to_bytes();
    let sig = AccountSignature::Ed25519(Ed25519SigData {
        signer_id: recovery_id,
        signature: BytesN::from_array(&env, &raw_sig),
    });

    let res = env.as_contract(&contract_id, || {
        PasskeyAccount::__check_auth(env.clone(), payload, sig, Vec::new(&env))
    });
    assert_eq!(res, Ok(()));
}

#[test]
fn opens_with_a_recovery_key_and_no_passkey() {
    let env = Env::default();
    let words_key = Ed25519SigningKey::from_bytes(&[0x55u8; 32]);
    let signer_id = Bytes::from_slice(&env, b"recovery-words");
    let public_key = BytesN::from_array(&env, &words_key.verifying_key().to_bytes());
    let signers = soroban_sdk::vec![
        &env,
        SignerRecord {
            signer_id: signer_id.clone(),
            key: SignerKey::Ed25519(public_key),
            label: String::from_str(&env, "recovery"),
        }
    ];
    let contract_id = env.register(PasskeyAccount, (signers,));
    assert_eq!(
        PasskeyAccountClient::new(&env, &contract_id).signer_count(),
        1
    );

    let check = |key: &Ed25519SigningKey| {
        let payload = env.crypto().sha256(&Bytes::from_slice(&env, b"pay"));
        let signature = BytesN::from_array(&env, &key.sign(&payload.to_array()).to_bytes());
        let sig = AccountSignature::Ed25519(Ed25519SigData {
            signer_id: signer_id.clone(),
            signature,
        });
        env.as_contract(&contract_id, || {
            PasskeyAccount::__check_auth(env.clone(), payload, sig, Vec::new(&env))
        })
    };
    assert_eq!(check(&words_key), Ok(()));
    let stranger = Ed25519SigningKey::from_bytes(&[0x56u8; 32]);
    let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check(&stranger)));
    assert!(refused.is_err());
}

#[test]
#[should_panic]
fn refuses_a_wallet_that_nobody_can_open() {
    let env = Env::default();
    env.register(PasskeyAccount, (Vec::<SignerRecord>::new(&env),));
}

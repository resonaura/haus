/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Full `node:crypto` native backend (`aws-lc-rs`) supporting SHA-1/256/384/512,
//! HMAC, HKDF, AES-256-GCM, ChaCha20-Poly1305, X25519 SPKI/PKCS#8/ECDH, and
//! Ed25519 signature verification for Haus Hub & Terminal IPC.

use aws_lc_rs::{aead, agreement, digest, hkdf, hmac, rand as lc_rand, signature};
use base64::Engine as _;
use rquickjs::{Ctx, Function, Object, Result as JsResult, TypedArray};
use serde::Serialize;

const X25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
];
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];
const X25519_PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04,
    0x20,
];

fn copy_typed_bytes(arr: TypedArray<'_, u8>) -> Vec<u8> {
    unsafe { arr.as_bytes().map(|s| s.to_vec()).unwrap_or_default() }
}

fn err_js(op: &'static str, msg: impl Into<String>) -> rquickjs::Error {
    rquickjs::Error::new_from_js_message("crypto", op, msg.into())
}

fn hash_bytes(algorithm: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let alg = match algorithm.to_ascii_lowercase().as_str() {
        "sha256" | "sha-256" => &digest::SHA256,
        "sha384" | "sha-384" => &digest::SHA384,
        "sha512" | "sha-512" => &digest::SHA512,
        "sha1" | "sha-1" => &digest::SHA1_FOR_LEGACY_USE_ONLY,
        other => return Err(format!("Unsupported hash algorithm: {other}")),
    };
    Ok(digest::digest(alg, data).as_ref().to_vec())
}

fn hmac_bytes(algorithm: &str, key: &[u8], data: &[u8]) -> Result<Vec<u8>, String> {
    let alg = match algorithm.to_ascii_lowercase().as_str() {
        "sha256" | "sha-256" => hmac::HMAC_SHA256,
        "sha384" | "sha-384" => hmac::HMAC_SHA384,
        "sha512" | "sha-512" => hmac::HMAC_SHA512,
        "sha1" | "sha-1" => hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
        other => return Err(format!("Unsupported HMAC algorithm: {other}")),
    };
    let signing_key = hmac::Key::new(alg, key);
    Ok(hmac::sign(&signing_key, data).as_ref().to_vec())
}

struct HkdfOutputLen(usize);

impl hkdf::KeyType for HkdfOutputLen {
    fn len(&self) -> usize {
        self.0
    }
}

fn hkdf_derive(
    algorithm: &str,
    ikm: &[u8],
    salt_bytes: &[u8],
    info: &[u8],
    keylen: usize,
) -> Result<Vec<u8>, String> {
    let alg = match algorithm.to_ascii_lowercase().as_str() {
        "sha256" | "sha-256" => hkdf::HKDF_SHA256,
        "sha384" | "sha-384" => hkdf::HKDF_SHA384,
        "sha512" | "sha-512" => hkdf::HKDF_SHA512,
        other => return Err(format!("Unsupported HKDF hash: {other}")),
    };
    let salt = hkdf::Salt::new(alg, salt_bytes);
    let prk = salt.extract(ikm);
    let info_slices = [info];
    let okm = prk
        .expand(&info_slices, HkdfOutputLen(keylen))
        .map_err(|_| "HKDF expand length exceeded limit".to_string())?;
    let mut out = vec![0u8; keylen];
    okm.fill(&mut out)
        .map_err(|_| "HKDF output fill failed".to_string())?;
    Ok(out)
}

fn aead_algorithm(name: &str) -> Result<&'static aead::Algorithm, String> {
    match name.to_ascii_lowercase().as_str() {
        "aes-256-gcm" => Ok(&aead::AES_256_GCM),
        "aes-128-gcm" => Ok(&aead::AES_128_GCM),
        "chacha20-poly1305" => Ok(&aead::CHACHA20_POLY1305),
        other => Err(format!("Unsupported cipher algorithm: {other}")),
    }
}

fn aead_seal(
    alg_name: &str,
    key_bytes: &[u8],
    iv: &[u8],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let alg = aead_algorithm(alg_name)?;
    let unbound = aead::UnboundKey::new(alg, key_bytes)
        .map_err(|_| "Invalid cipher key length".to_string())?;
    let key = aead::LessSafeKey::new(unbound);
    let nonce = aead::Nonce::try_assume_unique_for_key(iv)
        .map_err(|_| "Invalid AEAD nonce length".to_string())?;
    let mut in_out = plaintext.to_vec();
    let tag = key
        .seal_in_place_separate_tag(nonce, aead::Aad::from(aad), &mut in_out)
        .map_err(|_| "AEAD encryption failed".to_string())?;
    Ok((in_out, tag.as_ref().to_vec()))
}

fn aead_open(
    alg_name: &str,
    key_bytes: &[u8],
    iv: &[u8],
    aad: &[u8],
    ciphertext: &[u8],
    tag: &[u8],
) -> Result<Vec<u8>, String> {
    let alg = aead_algorithm(alg_name)?;
    let unbound = aead::UnboundKey::new(alg, key_bytes)
        .map_err(|_| "Invalid cipher key length".to_string())?;
    let key = aead::LessSafeKey::new(unbound);
    let nonce = aead::Nonce::try_assume_unique_for_key(iv)
        .map_err(|_| "Invalid AEAD nonce length".to_string())?;
    let mut buf = Vec::with_capacity(ciphertext.len() + tag.len());
    buf.extend_from_slice(ciphertext);
    buf.extend_from_slice(tag);
    let plaintext = key
        .open_in_place(nonce, aead::Aad::from(aad), &mut buf)
        .map_err(|_| "Unsupported state or unable to authenticate data".to_string())?;
    Ok(plaintext.to_vec())
}

fn encode_pem(label: &str, der: &[u8]) -> String {
    let b64 = base64::engine::general_purpose::STANDARD.encode(der);
    let mut out = format!("-----BEGIN {label}-----\n");
    for chunk in b64.as_bytes().chunks(64) {
        if let Ok(line) = std::str::from_utf8(chunk) {
            out.push_str(line);
            out.push('\n');
        }
    }
    out.push_str(&format!("-----END {label}-----"));
    out
}

fn decode_pem_or_der(input: &[u8]) -> Result<Vec<u8>, String> {
    if let Ok(text) = std::str::from_utf8(input) {
        let trimmed = text.trim();
        if trimmed.contains("-----BEGIN ") {
            let body: String = trimmed
                .lines()
                .filter(|line| !line.starts_with("-----BEGIN ") && !line.starts_with("-----END "))
                .map(str::trim)
                .collect();
            return base64::engine::general_purpose::STANDARD
                .decode(body.as_bytes())
                .map_err(|e| format!("Invalid PEM base64: {e}"));
        }
    }
    Ok(input.to_vec())
}

fn extract_raw_32_from_spki(der: &[u8], expected_prefix: &[u8; 12]) -> Result<[u8; 32], String> {
    if der.len() == 44 && der.starts_with(expected_prefix) {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(&der[12..44]);
        return Ok(raw);
    }
    if der.len() == 32 {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(der);
        return Ok(raw);
    }
    Err("Unsupported SPKI public key encoding".to_string())
}

fn extract_raw_32_from_pkcs8(der: &[u8], expected_prefix: &[u8; 16]) -> Result<[u8; 32], String> {
    if der.len() == 48 && der.starts_with(expected_prefix) {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(&der[16..48]);
        return Ok(raw);
    }
    if der.len() == 32 {
        let mut raw = [0u8; 32];
        raw.copy_from_slice(der);
        return Ok(raw);
    }
    Err("Unsupported PKCS#8 private key encoding".to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct X25519KeypairJson {
    public_spki_pem: String,
    public_spki_der_b64: String,
    private_pkcs8_pem: String,
    private_pkcs8_der_b64: String,
}

fn generate_x25519_keypair() -> Result<X25519KeypairJson, String> {
    let mut seed = [0u8; 32];
    lc_rand::fill(&mut seed).map_err(|_| "CSPRNG failure".to_string())?;
    let priv_key = agreement::PrivateKey::from_private_key(&agreement::X25519, &seed)
        .map_err(|_| "Failed constructing X25519 private key".to_string())?;
    let pub_key = priv_key
        .compute_public_key()
        .map_err(|_| "Failed deriving X25519 public key".to_string())?;

    let mut spki_der = Vec::with_capacity(44);
    spki_der.extend_from_slice(&X25519_SPKI_PREFIX);
    spki_der.extend_from_slice(pub_key.as_ref());

    let mut pkcs8_der = Vec::with_capacity(48);
    pkcs8_der.extend_from_slice(&X25519_PKCS8_PREFIX);
    pkcs8_der.extend_from_slice(&seed);
    seed.fill(0);

    Ok(X25519KeypairJson {
        public_spki_pem: encode_pem("PUBLIC KEY", &spki_der),
        public_spki_der_b64: base64::engine::general_purpose::STANDARD.encode(&spki_der),
        private_pkcs8_pem: encode_pem("PRIVATE KEY", &pkcs8_der),
        private_pkcs8_der_b64: base64::engine::general_purpose::STANDARD.encode(&pkcs8_der),
    })
}

fn x25519_diffie_hellman(priv_input: &[u8], pub_input: &[u8]) -> Result<Vec<u8>, String> {
    let priv_der = decode_pem_or_der(priv_input)?;
    let pub_der = decode_pem_or_der(pub_input)?;
    let mut priv_raw = extract_raw_32_from_pkcs8(&priv_der, &X25519_PKCS8_PREFIX)?;
    let pub_raw = extract_raw_32_from_spki(&pub_der, &X25519_SPKI_PREFIX)?;

    let priv_key = agreement::PrivateKey::from_private_key(&agreement::X25519, &priv_raw)
        .map_err(|_| "Invalid X25519 private key".to_string())?;
    priv_raw.fill(0);

    let peer_pub = agreement::UnparsedPublicKey::new(&agreement::X25519, pub_raw);
    agreement::agree(
        &priv_key,
        peer_pub,
        "X25519 key agreement failed".to_string(),
        |shared| Ok(shared.to_vec()),
    )
}

fn ed25519_verify(pub_input: &[u8], data: &[u8], sig: &[u8]) -> bool {
    let Ok(pub_der) = decode_pem_or_der(pub_input) else {
        return false;
    };
    let Ok(raw_pub) = extract_raw_32_from_spki(&pub_der, &ED25519_SPKI_PREFIX) else {
        return false;
    };
    let verifier = signature::UnparsedPublicKey::new(&signature::ED25519, raw_pub);
    verifier.verify(data, sig).is_ok()
}

pub fn register_crypto_shim<'js>(ctx: &Ctx<'js>, globals: &Object<'js>) -> JsResult<()> {
    let crypto_obj = Object::new(ctx.clone())?;

    crypto_obj.set(
        "randomBytes",
        Function::new(ctx.clone(), |ctx: Ctx<'js>, len: usize| -> JsResult<TypedArray<'js, u8>> {
            let mut buf = vec![0u8; len.min(16 * 1024 * 1024)];
            lc_rand::fill(&mut buf).map_err(|_| err_js("randomBytes", "CSPRNG error"))?;
            TypedArray::new_copy(ctx, buf)
        })?,
    )?;

    crypto_obj.set(
        "hash",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>, alg: String, data: TypedArray<'js, u8>| -> JsResult<TypedArray<'js, u8>> {
                let bytes = copy_typed_bytes(data);
                let out = hash_bytes(&alg, &bytes).map_err(|e| err_js("hash", e))?;
                TypedArray::new_copy(ctx, out)
            },
        )?,
    )?;

    crypto_obj.set(
        "hmac",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>,
             alg: String,
             key: TypedArray<'js, u8>,
             data: TypedArray<'js, u8>|
             -> JsResult<TypedArray<'js, u8>> {
                let k = copy_typed_bytes(key);
                let d = copy_typed_bytes(data);
                let out = hmac_bytes(&alg, &k, &d).map_err(|e| err_js("hmac", e))?;
                TypedArray::new_copy(ctx, out)
            },
        )?,
    )?;

    crypto_obj.set(
        "hkdfSync",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>,
             alg: String,
             ikm: TypedArray<'js, u8>,
             salt: TypedArray<'js, u8>,
             info: TypedArray<'js, u8>,
             keylen: usize|
             -> JsResult<TypedArray<'js, u8>> {
                let out = hkdf_derive(
                    &alg,
                    &copy_typed_bytes(ikm),
                    &copy_typed_bytes(salt),
                    &copy_typed_bytes(info),
                    keylen,
                )
                .map_err(|e| err_js("hkdfSync", e))?;
                TypedArray::new_copy(ctx, out)
            },
        )?,
    )?;

    crypto_obj.set(
        "aeadSeal",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>,
             alg: String,
             key: TypedArray<'js, u8>,
             iv: TypedArray<'js, u8>,
             aad: TypedArray<'js, u8>,
             plaintext: TypedArray<'js, u8>|
             -> JsResult<TypedArray<'js, u8>> {
                let (mut ct, tag) = aead_seal(
                    &alg,
                    &copy_typed_bytes(key),
                    &copy_typed_bytes(iv),
                    &copy_typed_bytes(aad),
                    &copy_typed_bytes(plaintext),
                )
                .map_err(|e| err_js("aeadSeal", e))?;
                // Return `[tag(16)][ciphertext(...)]` in one buffer.
                let mut combined = Vec::with_capacity(tag.len() + ct.len());
                combined.extend_from_slice(&tag);
                combined.append(&mut ct);
                TypedArray::new_copy(ctx, combined)
            },
        )?,
    )?;

    crypto_obj.set(
        "aeadOpen",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>,
             alg: String,
             key: TypedArray<'js, u8>,
             iv: TypedArray<'js, u8>,
             aad: TypedArray<'js, u8>,
             ciphertext: TypedArray<'js, u8>,
             tag: TypedArray<'js, u8>|
             -> JsResult<TypedArray<'js, u8>> {
                let pt = aead_open(
                    &alg,
                    &copy_typed_bytes(key),
                    &copy_typed_bytes(iv),
                    &copy_typed_bytes(aad),
                    &copy_typed_bytes(ciphertext),
                    &copy_typed_bytes(tag),
                )
                .map_err(|e| err_js("aeadOpen", e))?;
                TypedArray::new_copy(ctx, pt)
            },
        )?,
    )?;

    crypto_obj.set(
        "generateX25519Keypair",
        Function::new(ctx.clone(), || -> JsResult<String> {
            let pair = generate_x25519_keypair().map_err(|e| err_js("generateKeyPairSync", e))?;
            serde_json::to_string(&pair).map_err(|e| err_js("generateKeyPairSync", e.to_string()))
        })?,
    )?;

    crypto_obj.set(
        "diffieHellmanX25519",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>,
             priv_bytes: TypedArray<'js, u8>,
             pub_bytes: TypedArray<'js, u8>|
             -> JsResult<TypedArray<'js, u8>> {
                let shared = x25519_diffie_hellman(
                    &copy_typed_bytes(priv_bytes),
                    &copy_typed_bytes(pub_bytes),
                )
                .map_err(|e| err_js("diffieHellman", e))?;
                TypedArray::new_copy(ctx, shared)
            },
        )?,
    )?;

    crypto_obj.set(
        "ed25519Verify",
        Function::new(
            ctx.clone(),
            |pub_bytes: TypedArray<'_, u8>,
             data: TypedArray<'_, u8>,
             sig: TypedArray<'_, u8>|
             -> bool {
                ed25519_verify(
                    &copy_typed_bytes(pub_bytes),
                    &copy_typed_bytes(data),
                    &copy_typed_bytes(sig),
                )
            },
        )?,
    )?;

    globals.set("__hausCrypto", crypto_obj)?;
    Ok(())
}

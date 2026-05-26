# Drivers and algorithms

Voltis ships four cipher drivers in v1. The driver registry is keyed by `EncryptionAlgorithm` so the same string drives both `Lockbox.driver(...)` selection and the payload envelope's `alg` field.

| Algorithm | Constant | Tier | Backed by |
|---|---|---|---|
| AES-256-GCM | `EncryptionAlgorithm.Aes256Gcm` | **Recommended** | `node:crypto` (BoringSSL) |
| AES-128-GCM | `EncryptionAlgorithm.Aes128Gcm` | Alternative | `node:crypto` (BoringSSL) |
| ChaCha20-Poly1305 | `EncryptionAlgorithm.ChaCha20Poly1305` | Alternative | `@noble/ciphers` (pure JS) |
| AES-256-CBC + HMAC | `EncryptionAlgorithm.Aes256Cbc` | **Legacy / interop only** | `node:crypto` (BoringSSL) |

All four register unconditionally at boot — there's no probe gate, no graceful-degrade path. Any of them is available via `Lockbox.driver(...)` regardless of which is the configured default.

---

## Picking a default

For 99% of apps: leave `APP_CIPHER=aes-256-gcm`. The reasons it's the default:

- **AEAD** (authenticated encryption with associated data) — single primitive handles both confidentiality and integrity.
- **Hardware acceleration** — AES-NI is on every modern x86_64 and arm64 CPU. The crypto cost is essentially free compared to the JSON envelope work.
- **256-bit key** — equivalent to your `APP_KEY` size; no entropy loss in the derive step.
- **96-bit IV** — exactly what NIST SP 800-38D recommends for AES-GCM, and what the counter-based IV generator produces.
- **128-bit auth tag** — NIST SP 800-38D's recommended tag length.

Pick a different default only if you have a specific reason:

- **`aes-128-gcm`** — measurably faster when AES-NI is the throughput bottleneck and 128 bits of key entropy is enough for your threat model. Same envelope format, same AEAD discipline, just a smaller key.
- **`chacha20-poly1305`** — when you want AEAD without depending on AES hardware acceleration (embedded targets, paranoia about side-channels in AES-NI). Pure-JS implementation, runs identically anywhere Bun/Node runs.
- **`aes-256-cbc`** — only for interop with existing CBC-encrypted data from another system. Don't ship new designs against it.

Old payloads keep decrypting under their original algorithm regardless of what `default` is — see [Format-config rotation safety](./wire-format.md#format-config-rotation-safety). Changing `APP_CIPHER` only affects what `Lockbox.encrypt(...)` produces going forward.

---

## AES-256-GCM (default)

```typescript
import { Lockbox, EncryptionAlgorithm } from 'voltis/encryption';

// Just `Lockbox.encrypt(...)` already uses this when APP_CIPHER is unset.
const token = await Lockbox.driver(EncryptionAlgorithm.Aes256Gcm).encrypt(value);
```

| Property | Value |
|---|---|
| Cipher | AES-256-GCM |
| Key length | 32 bytes (256 bits) |
| IV length | 12 bytes (96 bits), counter-based |
| Auth tag length (produced) | 16 bytes (128 bits) |
| Auth tag length (accepted on decrypt) | `[12, 16]` bytes — NIST SP 800-38D §5.2.1.2 floor at 96 bits |
| AAD | Bound into the auth tag |
| Backed by | `node:crypto.createCipheriv('aes-256-gcm', ...)` |

The driver hardcodes the encrypt-side auth tag length at 16 bytes, but the decrypt side derives the tag length from the payload's actual tag bytes (within the accepted range) — so even if a future minor version exposes tag-length tuning, old data keeps decrypting forever. See [Format-config rotation safety](./wire-format.md#format-config-rotation-safety).

Tag lengths below 12 bytes are rejected at decrypt — a forged short tag would unacceptably lower the per-attempt forgery probability (a 4-byte tag gives ~2⁻³² odds instead of 2⁻¹²⁸). The rejection happens twice for defence in depth: `PayloadSerializer.decode` raises `InvalidPayloadError("field-length:tag")` at parse time, and the driver itself raises `TamperedPayloadError` as a backstop. See [Wire format — tag](./wire-format.md#tag--auth-tag).

---

## AES-128-GCM

```typescript
const token = await Lockbox.driver(EncryptionAlgorithm.Aes128Gcm).encrypt(value);
```

| Property | Value |
|---|---|
| Cipher | AES-128-GCM |
| Key length | 16 bytes (128 bits) |
| IV length | 12 bytes (96 bits), counter-based |
| Auth tag length (produced) | 16 bytes (128 bits) |
| Auth tag length (accepted on decrypt) | `[12, 16]` bytes — NIST SP 800-38D §5.2.1.2 floor at 96 bits |
| AAD | Bound into the auth tag |
| Backed by | `node:crypto.createCipheriv('aes-128-gcm', ...)` |

Same `AesGcmDriver` implementation as AES-256-GCM, parameterised on key length. The HKDF derivation produces a 16-byte key instead of 32. The 128-bit tag length and the `[12, 16]` accept-on-decrypt range match AES-256-GCM — the tag length is independent of the cipher's key size.

---

## ChaCha20-Poly1305

```typescript
const token = await Lockbox.driver(EncryptionAlgorithm.ChaCha20Poly1305).encrypt(value);
```

| Property | Value |
|---|---|
| Cipher | ChaCha20 |
| MAC | Poly1305 |
| Key length | 32 bytes (256 bits) |
| Nonce length | 12 bytes (96 bits), counter-based |
| Auth tag length (produced and accepted) | exactly 16 bytes (128 bits), fixed by RFC 8439 |
| AAD | Bound into the Poly1305 tag |
| Backed by | `@noble/ciphers/chacha` (pure JS) |

Unlike AES-GCM, the ChaCha20-Poly1305 tag length is **fixed at exactly 16 bytes** by RFC 8439 — there is no truncation or extension variant. The decrypt path enforces this strictly: any other tag length is rejected before the cipher runs, both at `PayloadSerializer.decode` (as `InvalidPayloadError("field-length:tag")`) and at the driver itself (as `TamperedPayloadError`) for defence in depth. See [Wire format — tag](./wire-format.md#tag--auth-tag).

ChaCha20-Poly1305 is backed by `@noble/ciphers` rather than `node:crypto` because Bun's BoringSSL build does not expose `chacha20-poly1305` via `node:crypto.getCiphers()`. The pure-JS implementation keeps the driver runtime-agnostic — same code, same behaviour, on Bun and on Node.

The performance penalty of pure-JS vs native is minimal here: ChaCha20 was designed for fast software implementation, and the throughput difference vs AES-NI matters only at sustained bulk-data rates. For Voltis's normal use cases (cookies, tokens, encrypted columns) it's invisible.

---

## AES-256-CBC + HMAC-SHA256 (legacy)

```typescript
const token = await Lockbox.driver(EncryptionAlgorithm.Aes256Cbc).encrypt(value);
```

| Property | Value |
|---|---|
| Cipher | AES-256-CBC |
| MAC | HMAC-SHA-256 (configurable to SHA-384 / SHA-512) |
| Key length | 32 bytes (input to HKDF-derive AES key + HMAC key separately) |
| IV length | 16 bytes (random, not counter-based — CBC needs unpredictability) |
| Auth | **Encrypt-then-MAC** over `mac_alg || iv || ciphertext || aad` |
| MAC algorithm | Embedded per-payload as `mac_alg` |
| Backed by | `node:crypto` |

CBC is the only driver with a v1 tunable: `encryption.drivers.aes-256-cbc.hmac` selects the HMAC algorithm used for new encryptions. The choice is embedded in each CBC payload as the `mac_alg` envelope field, so rotating the config value only affects new encryptions — every old CBC payload keeps verifying with the algorithm it was produced under.

### Sub-key derivation

CBC is **not** AEAD — the HMAC key has to be separate from the AES key. The driver runs HKDF a second time on the per-purpose derived key to produce two cryptographically independent sub-keys:

- AES sub-key (32 bytes), `info: "voltis.encryption.cbc.aes"`.
- HMAC sub-key sized to match the chosen HMAC's underlying hash **block size** — 64 bytes for SHA-256, 128 bytes for SHA-384, 128 bytes for SHA-512 (SHA-384 and SHA-512 share the 1024-bit Merkle–Damgård block). `info: "voltis.encryption.cbc.hmac.<algorithm>"`.

The HMAC key length is the block size of the underlying hash function, not the hash output size — RFC 2104 §2's preprocessing hashes longer keys down to the output size, so the block size is the optimal length for full effective entropy without waste. The hash output sizes (32 / 48 / 64) are what each CBC payload's `mac` field carries on the wire, not what the HMAC key is sized to.

The HMAC info string includes the algorithm name so re-deriving under a different HMAC choice produces a distinct HMAC sub-key.

### Verify-then-decrypt

The CBC driver verifies the HMAC **before** attempting any decryption — the classic encrypt-then-MAC, verify-then-decrypt order that closes the Lucky13 / POODLE class of padding-oracle attacks. A MAC failure throws `TamperedPayloadError` without the cipher ever being instantiated.

### When to use CBC

Only for interop with existing CBC-encrypted data from another system (a legacy app you're migrating, an external service that produces CBC payloads, an older dataset). Don't choose CBC for greenfield work — AES-256-GCM gives you everything CBC does, plus AEAD discipline in a single primitive instead of two.

---

## Driver dispatch on decrypt

Decrypt routing is by the payload's embedded `alg` field, **not** by `APP_CIPHER`. That's how old payloads keep decrypting after you change the default:

```typescript
// APP_CIPHER=aes-256-gcm (current default)

const oldCbc = await Lockbox.decrypt(payloadFromLastYear);
// Manager reads payload.alg → 'aes-256-cbc'
// Dispatches to AesCbcHmacDriver → decrypts successfully
```

If the payload's `alg` is unknown (e.g. a future cipher this binary doesn't have a driver for), the manager throws `UnsupportedAlgorithmError` naming the offending value and listing the supported set.

---

## Custom drivers

The `EncryptionDriver` abstract base is exported from `voltis/encryption`. You can subclass it to register a custom cipher — useful when you need to integrate with an HSM, route through a KMS, or ship a cipher that's not in the v1 set (post-quantum, AES-GCM-SIV, etc.).

```typescript
import {
    EncryptionDriver,
    EncryptionAlgorithm,
    type EncryptInput,
    type EncryptOutput,
    type DecryptInput,
} from 'voltis/encryption';

export class MyHsmDriver extends EncryptionDriver {
    public override readonly algorithm = 'my-hsm' as EncryptionAlgorithm;
    public override readonly keyLength = 32;
    public override readonly ivLength = 12;

    public override async encrypt(input: EncryptInput): Promise<EncryptOutput> {
        // Delegate to the HSM. Return { iv, ciphertext, tag } for AEAD,
        // or { iv, ciphertext, mac, macAlgorithm } for an encrypt-then-MAC scheme.
    }

    public override async decrypt(input: DecryptInput): Promise<Buffer> {
        // input.tag is set for AEAD payloads; input.mac and input.macAlgorithm are set for MAC-based.
        // Throw TamperedPayloadError on auth failure.
    }
}
```

Currently the driver registry is built inside `EncryptionFrameworkModule.register()`, so registering a custom driver requires either:

1. Building your own framework module that swaps in a custom drivers map, or
2. (Future v2) A documented extension point on `EncryptionFrameworkModule` for adding/replacing drivers from userland.

Either way, the contract is the same: implement `encrypt` and `decrypt` on the base class, expose stable `algorithm` / `keyLength` / `ivLength` properties, and the rest of the framework (envelope serialization, AAD construction, kid lookup, AAD-binding) keeps working unchanged.

### Authentication discipline for custom drivers

- **AEAD drivers** (`tag` returned from `encrypt`, `tag` consumed by `decrypt`): the cipher's native auth tag covers ciphertext + AAD. Throw `TamperedPayloadError` if the cipher rejects the tag.
- **MAC-based drivers** (`mac` + `macAlgorithm` returned, both consumed by `decrypt`): verify the MAC **before** decrypting. The Lucky13 / POODLE class of attacks rely on padding-oracle behaviour — verify-then-decrypt closes them.

The `EncryptionDriver` JSDoc spells this out — the framework can't enforce it, but the contract is clear.

---

## What the framework adds on top of the driver

Drivers don't see envelopes, purposes, or kid lookups — those live in `EncryptionManager`. A driver gets:

- `derivedKey` — the per-purpose HKDF output sized to `keyLength`.
- `iv` (decrypt only) — the bytes that came off the wire.
- `aad` — the bytes constructed by `EnvelopeFields.buildAad(version, purpose, userAad)`.
- `ciphertext` (decrypt only) — the bytes that came off the wire.
- `tag` / `mac` / `macAlgorithm` (decrypt only) — the auth bits from the envelope.

And returns (encrypt) the IV it generated, the ciphertext, and either `tag` (AEAD) or `mac` + `macAlgorithm` (MAC-based).

That separation keeps drivers stateless and replaceable. Adding a new driver doesn't touch envelope code, AAD construction, or rotation logic.

---

## Related

- [The Lockbox facade — `driver(...)`](./lockbox.md#lockboxdrivername) — selecting a non-default driver per call.
- [Configuration](./configuration.md#config-encryption-ts-cipher-selection-and-tunables) — `default` cipher and `aes-256-cbc.hmac` tunable.
- [Wire format — alg + per-algorithm fields](./wire-format.md) — what each driver writes to the envelope.
- [Errors — `UnsupportedAlgorithmError`](./errors.md#unsupportedalgorithmerror) — decrypt-time mismatch handling.

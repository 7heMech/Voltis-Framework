# General-purpose hashing — the `Hasher` facade

`Hasher` is a stateless static class for **fast, deterministic** hashing — the partner of `Hash` for everything that isn't password hashing. Six concerns live here:

- Content digesting (file integrity, ETags, content-addressed storage)
- HMAC (webhook signing, API key verification, signed tokens)
- HKDF key derivation (deriving cryptographically independent keys from a root secret)
- Secure random bytes / strings / UUIDs / integers
- Token generation paired with timing-safe verification
- Typed HMAC key generation (`KeyObject`)

There is no DI binding for `Hasher` — every method is a pure function from inputs to output. Calling `Hasher.sha256(...)` from a module's top-level config load works the same as calling it from inside a request handler.

---

## Digests

### `digest` — generic dispatch

```typescript
import { Hasher, DigestAlgorithm, DigestEncoding } from 'voltis/hashing';

// Default: SHA-256, hex encoding
const hex = Hasher.digest('hello');
// → "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"

// Explicit algorithm + encoding
const b64 = Hasher.digest('hello', {
    algorithm: DigestAlgorithm.Sha512,
    encoding: DigestEncoding.Base64Url,
});
```

Use the generic `digest` method when the algorithm comes from config or a generic dispatch path. For everyday use, the per-algorithm shorthands are cleaner.

### Per-algorithm shorthands

```typescript
Hasher.sha256(data);                            // SHA-256, hex
Hasher.sha256(data, { encoding: 'base64url' }); // SHA-256, base64url
Hasher.sha384(data);
Hasher.sha512(data);
Hasher.blake2b(data);                           // 256-bit by default
Hasher.blake2b(data, { bits: 512 });            // 512-bit variant
Hasher.blake3(data);                            // via @noble/hashes
Hasher.md5(data);                               // legacy — see below
Hasher.sha1(data);                              // legacy — see below
```

### Accepted inputs

Every digest method accepts `string | Buffer | Uint8Array`. UTF-8 strings and the equivalent `Buffer.from(str, 'utf8')` produce identical output — there's no ambient encoding to worry about. Multibyte input (emoji, combining marks) is handled correctly because the underlying `Bun.CryptoHasher` and `@noble/hashes` paths treat the input as raw bytes.

### Encodings

| Encoding              | Use case                                                  |
| --------------------- | --------------------------------------------------------- |
| `'hex'` (default)     | Debugging, logging, DB storage of digests                 |
| `'base64'`            | Binary-safe transport (email payloads, request headers)   |
| `'base64url'`         | URLs, JWTs, cookies, magic links — drop-in URL-safe       |

`DigestEncoding` is exported as both a value (enum-style accessor) and a type:

```typescript
const result = Hasher.sha256(data, { encoding: DigestEncoding.Base64Url });
// or
const result = Hasher.sha256(data, { encoding: 'base64url' });
```

Both forms type-check. The runtime validator catches the case where a config value supplies something other than the three accepted strings — `InvalidEncodingError` is thrown in that case.

### Supported algorithms

```typescript
DigestAlgorithm.Sha256
DigestAlgorithm.Sha384
DigestAlgorithm.Sha512
DigestAlgorithm.Blake2b256
DigestAlgorithm.Blake2b512
DigestAlgorithm.Blake3      // routed through @noble/hashes; everything else via Bun.CryptoHasher
DigestAlgorithm.Md5         // legacy
DigestAlgorithm.Sha1        // legacy
```

The list is intentionally narrow. Calling `Hasher.digest(data, { algorithm: 'sha224' })` (or any other name not in this set) throws `UnsupportedAlgorithmError` whose message lists every supported algorithm. Bun's underlying `CryptoHasher` supports more algorithms — they're deliberately not surfaced; if you reach for one, write a focused justification before adding it.

### Legacy algorithms (`md5`, `sha1`)

Both still work for non-cryptographic use cases (file checksums, ETags, git compatibility). They are **not safe for password hashing, signature verification, or token generation** — the algorithms are vulnerable to collision attacks at modern compute scale.

The first call to `Hasher.md5(...)` or `Hasher.sha1(...)` per process logs a one-shot warning on the `Hashing` channel:

```
'md5' is a legacy digest algorithm and must not be used for security-sensitive purposes (passwords, tokens, signatures). Prefer SHA-256 or stronger. To suppress this warning, set 'hashing.legacyWarnings: false' in 'config/hashing.ts'.
```

Where no logger is bound, such as in a unit test or a script that uses the Hasher without booting the app, the warning goes to stderr instead, prefixed `[voltis/hashing]`.

Set `legacyWarnings: false` in `config/hashing.ts` only after auditing every call site to confirm the use is genuinely non-cryptographic.

---

## HMAC

```typescript
import { Hasher } from 'voltis/hashing';

// Compute (default: HMAC-SHA512, hex output — 128-char digest)
const mac = Hasher.hmac('payload-to-sign', 'secret-key');

// Timing-safe verify — the ONLY sanctioned path for comparing HMACs
const valid = Hasher.verifyHmac('payload-to-sign', 'secret-key', mac);
```

### Why HMAC-SHA512 as the default (not HMAC-SHA256)

The framework defaults to HMAC-SHA512 for the same reasons it defaults to SHA-512 for [the pepper layer](./pepper.md#why-sha-512-specifically-not-sha-256) and [token hashing](#why-sha-512-specifically-not-sha-256):

- **Speed on 64-bit platforms.** SHA-512 operates on 64-bit words natively, so on Bun it is typically ~1.3–1.6× faster than SHA-256 per HMAC call.
- **Compliance optics.** Audit frameworks that mandate "largest available SHA-2 digest" satisfy cleanly.

**HMAC-SHA512 is not cryptographically stronger than HMAC-SHA256 for general use.** Both offer forgery resistance well beyond any practical attack with a sensibly-sized key. The choice is operational, not security-driven.

When you need to **match a wire format you don't control** — e.g. verifying a webhook signature from a provider that emits HMAC-SHA256 — pass the algorithm explicitly:

```typescript
const valid = Hasher.verifyHmac(payload, sharedSecret, providerSignature, {
    algorithm: DigestAlgorithm.Sha256,
});
```

### Algorithm and encoding options

```typescript
const mac = Hasher.hmac('payload', 'key', {
    algorithm: DigestAlgorithm.Sha256,         // override default (SHA-512) when wire-compatibility requires it
    encoding: DigestEncoding.Base64Url,
});
```

HMAC-compatible algorithms are a strict subset of the digest set — the SHA family plus MD5 and SHA-1 (for legacy protocol compatibility). BLAKE2 and BLAKE3 have their own keyed modes that are not classical HMAC and are rejected with `UnsupportedAlgorithmError`.

### Accepted key shapes

```typescript
// String — normalised to UTF-8 bytes at the boundary
Hasher.hmac('payload', 'string-key');

// Buffer — passed through as-is
Hasher.hmac('payload', Buffer.from('binary-key'));

// KeyObject — the typed alternative (recommended for long-lived keys)
const typedKey = await Hasher.generateHmacKey(256);
Hasher.hmac('payload', typedKey);
```

String keys are explicitly UTF-8-encoded at the boundary — never the platform-ambient default — so the same key value produces the same bytes everywhere. `Buffer` and `KeyObject` are accepted directly.

### Why timing-safe verify matters

`crypto.timingSafeEqual` (and the framework wrapper) takes constant time regardless of where two values diverge. Plain `===` short-circuits on the first mismatching character, leaking position information that an attacker can amplify over thousands of requests into a one-character-at-a-time key recovery. Webhook verification is a classic victim of this footgun.

`Hasher.verifyHmac` is the only HMAC-comparison API the module exposes. The raw computed digest is returned by `Hasher.hmac` for storage/transmission, but **never compare it with `===`** — always call back through `verifyHmac` on the receive path.

### Generating typed HMAC keys

```typescript
const key256 = await Hasher.generateHmacKey();        // default: 256 bits
const key384 = await Hasher.generateHmacKey(384);
const key512 = await Hasher.generateHmacKey(512);

key256.type;              // "secret"
key256.symmetricKeySize;  // 32 (bytes)
```

`KeyObject` carries typed metadata (`type`, `asymmetricKeyType`, `symmetricKeySize`) that `Buffer` does not. It is also `structuredClone`-able for transfer between worker threads (Bun ≥ 1.2.11). Starting with `KeyObject` for HMAC keys keeps Voltis aligned with how cryptographic material is handled framework-wide — the [Encryption module](../encryption/index.md) follows the same discipline.

For ad-hoc HMAC use a raw string or Buffer key is fine; `generateHmacKey` is the right primitive for keys you'll persist or pass through DI.

---

## HKDF — key derivation

`Hasher.hkdf` implements **HKDF** (RFC 5869) — the standard way to derive one or more cryptographically independent keys from a high-entropy root secret. The Encryption module is the primary consumer (every cipher key Lockbox uses is HKDF-derived from `APP_KEY` with a purpose-specific `info` string), but `hkdf` is exposed publicly so userland can derive its own purpose-specific keys from any high-entropy root.

```typescript
import { Hasher, DigestAlgorithm } from 'voltis/hashing';

const rootKey = Buffer.from('...32 bytes of high-entropy material...');

// Derive a 32-byte key for one purpose
const sessionSigningKey = Hasher.hkdf(rootKey, 'app.session.signing', 32);

// Derive an entirely independent 32-byte key for a different purpose
const apiSigningKey = Hasher.hkdf(rootKey, 'app.api.signing', 32);
```

Same root + same `info` always produces the same output (HKDF is deterministic) — so derivation is repeatable across processes with no coordination. Different `info` values produce cryptographically independent outputs.

### Signature

```typescript
Hasher.hkdf(
    ikm: string | Buffer,
    info: string | Buffer,
    length: number,
    options?: {
        readonly salt?: string | Buffer;       // defaults to empty buffer per RFC 5869
        readonly hash?: DigestAlgorithm;       // SHA-256 (default), SHA-384, or SHA-512
    }
): Buffer
```

| Parameter | Meaning |
|---|---|
| `ikm` | Input keying material — typically a parsed `APP_KEY` or another high-entropy root secret. |
| `info` | Purpose / context bytes — distinguishes derived keys. Different `info` ⇒ independent output. |
| `length` | Desired output length in bytes (1..255 × HashLen). |
| `options.salt` | Optional salt. Defaults to an empty buffer (RFC 5869 allows empty salt; output is still distinct per `info`). |
| `options.hash` | SHA-256 (default), SHA-384, or SHA-512. Restricted to the SHA-2 family. |

### What HKDF is not

**HKDF is not a password hashing function.** It assumes the input keying material is already high-entropy (random bytes, an existing 256-bit secret). It does **not** stretch low-entropy passwords. For passwords, use `Hash.make()` — see [Passwords](./passwords.md).

Specifically, do **not** do this:

```typescript
// ❌ WRONG — passwords are low-entropy. HKDF doesn't stretch.
const key = Hasher.hkdf(userPassword, 'derive-aes-key', 32);

// ✅ RIGHT — use a password-hashing function for low-entropy inputs.
const stored = await Hash.make(userPassword);
```

### Errors

- `RangeError` — `length` out of bounds (< 1 or > 255 × HashLen), or `info` exceeds 1024 bytes (matches `node:crypto.hkdfSync`'s own limit).
- `UnsupportedAlgorithmError` — `options.hash` is not one of SHA-256, SHA-384, SHA-512.

### Backed by

`node:crypto.hkdfSync` — synchronous because the work is microseconds-fast (two HMAC operations for typical sizes); async dispatch would dominate the actual computation.

---

## Secure random

`Hasher` is the canonical entry point for cryptographic randomness across the framework. Every other module that needs entropy (validation IDs, and the [session](../session/index.md)'s IDs, from `generateToken()`, and CSRF tokens) imports from here rather than reaching for `crypto.randomBytes` directly. Intentional centralisation — there's exactly one place to audit.

### `randomBytes(bytes: number): Buffer`

```typescript
const bytes = Hasher.randomBytes(32); // 32 random bytes
```

Synchronous because `node:crypto.randomBytes(size)` blocks only if the OS entropy pool is exhausted — not a realistic concern on any modern system. Synchronous return keeps the common use cases (token IDs, CSRF values, salts) ergonomic at call sites that don't need to be async.

Throws `RangeError` for non-positive integers or non-integer inputs.

### `randomString(bytes: number, encoding?: DigestEncoding): string`

```typescript
const id = Hasher.randomString(32);                          // base64url (URL-safe)
const hex = Hasher.randomString(32, DigestEncoding.Hex);     // hex
const b64 = Hasher.randomString(32, DigestEncoding.Base64);  // standard base64
```

Default encoding is `base64url` — the right choice for tokens, IDs, and any value that may appear in a URL or cookie. Uses `+`/`/` → `-`/`_` and strips padding (`=`).

### `randomUuid(): string`

```typescript
const id = Hasher.randomUuid(); // "e7af1f1a-58e9-4d6e-9d7b-3c5a4e8c5c89"
```

A UUID v4 from `node:crypto.randomUUID`. Always 36 characters in the canonical format.

### `randomInt(min: number, max: number): number`

```typescript
const dice = Hasher.randomInt(1, 7);   // [1, 7) → returns 1..6
const port = Hasher.randomInt(49152, 65536); // ephemeral-port picker
```

Returns a uniformly random integer in the half-open range `[min, max)`. Wraps `node:crypto.randomInt` with the same constraints:

- Both bounds must be non-negative integers
- `min < max` (a degenerate range is a programmer error)
- `max - min ≤ 2^48`

Any violation throws `RangeError`.

---

## Tokens

`Hasher.generateToken` and `Hasher.verifyToken` are a separate API from password hashing because **token verification has completely different cost characteristics**.

A password is low-entropy and human-chosen, which is why Argon2id's expensive work factor exists — to defend against GPU-accelerated dictionary attacks. A token is already 32 random bytes (256 bits of entropy) — applying Argon2id to it would burn ~200ms per verify call without buying any security. A single fast SHA-2 digest is sufficient and orders of magnitude cheaper.

Exposing both surfaces with different names prevents the "developer reaches for `Hash.make(token)` and accidentally pays 200ms per token-verify request" footgun.

### Why SHA-512 specifically (not SHA-256)

The token hash is **SHA-512**, not SHA-256. The reasoning is operational, not cryptographic:

- **Speed on 64-bit platforms.** SHA-512 operates on 64-bit words natively, so on Bun (64-bit) it is typically ~1.3–1.6× faster than SHA-256 despite the larger output. Token-verify is a hot path on most apps with a reset / API-key flow.
- **Compliance optics.** Some audit frameworks mandate "largest available SHA-2 digest"; SHA-512 satisfies that prescription cleanly.

**SHA-512 is not cryptographically stronger than SHA-256 for this use case.** Both digests offer preimage resistance well beyond any practical attack — `2^256` vs `2^512` operations respectively, with neither broken in any meaningful sense. The actual ceiling on an attacker who has the hash column but not the token is the **token's own 256-bit entropy**, not the digest function. Either digest would be safe; SHA-512 is the marginally better technical default for this runtime, no more, no less. Don't read this section as a general "SHA-512 > SHA-256" claim — that framing is misleading anywhere outside this specific use case (hashing high-entropy inputs).

### Generate

```typescript
const { token, hash } = Hasher.generateToken();           // 32 bytes default
const { token, hash } = Hasher.generateToken({ bytes: 64 }); // longer token
```

Send `token` to the user (in a reset email, an API response, a magic-link URL). Store `hash` in the database. **Never store the raw token** — if the database is compromised, every active token is immediately usable; storing only the hash mitigates the leak.

The `token` is base64url-encoded (43 chars for the default 32-byte length); the `hash` is hex-encoded SHA-512 of that token string (128 chars). See ["Why SHA-512 specifically"](#why-sha-512-specifically-not-sha-256) above for the rationale.

### Verify

```typescript
const valid = Hasher.verifyToken(submittedToken, storedHash);
```

Hashes the submitted token the same way `generateToken` did and timing-safe-compares against the stored hash. Returns `false` for tampered tokens, wrong-length stored hashes, and any other failure mode — never throws.

### A complete password-reset flow

```typescript
// Issuing a reset link
async function issueResetLink(emailAddress: string): Promise<void>
{
    const user = await users.findByEmail(emailAddress);
    if (user === null) return; // don't leak whether the address exists

    const { token, hash } = Hasher.generateToken();
    await resetTokens.create({
        userId: user.id,
        tokenHash: hash,
        expiresAt: Clock.now().plus(Duration.ofHours(1)),
    });

    // send(), not queue(): a queued mail's props are written to the queue's
    // tables, and the raw token must never be stored.
    await Mail.to(user.emailAddress).send(PasswordResetMail, { token });
}

// Consuming the reset link
async function consumeResetToken(submittedToken: string, newPassword: string): Promise<boolean>
{
    // Find a candidate token — the WHERE here uses a (cheap) hash of
    // the submitted token, so the DB query doesn't reveal length info.
    // SHA-512 here matches what generateToken stored.
    const candidate = await resetTokens.findByHash(Hasher.sha512(submittedToken));
    if (candidate === null) return false;
    if (candidate.expiresAt.isBefore(Clock.now())) return false;

    // Timing-safe equality check — the only sanctioned comparison.
    if (!Hasher.verifyToken(submittedToken, candidate.tokenHash)) return false;

    await users.update(candidate.userId, {
        passwordHash: await Hash.make(newPassword),
    });
    await resetTokens.delete(candidate.id);
    return true;
}
```

---

## Streaming

A streaming digest API (`Hasher.stream(source, options?)`) was designed in the original module plan but is **not yet implemented**. The concrete contract is deferred until the FileSystem module lands and pins down the `ReadableStream` shape the framework will surface at its boundary.

When it ships, the signature will be roughly:

```typescript
public static stream(
    source: ReadableStream<Uint8Array>,
    options?: HasherOptions
): Promise<string>;
```

Use case: hashing file uploads, large request bodies, content-addressed storage. For now, if you genuinely need to hash a streamed input, do it manually with a `Bun.CryptoHasher` instance and `.update()` in a loop — and watch this page for the public surface.

---

## Errors thrown by `Hasher`

| Error                       | Thrown when                                                  |
| --------------------------- | ------------------------------------------------------------ |
| `UnsupportedAlgorithmError` | Algorithm name not in `DigestAlgorithm`; or HMAC with BLAKE2/3 |
| `InvalidEncodingError`      | Encoding name not in `'hex'` / `'base64'` / `'base64url'`    |
| `RangeError`                | `randomBytes` / `randomInt` bounds violations                |

The first two extend `HashingError` and are caught by the family base. `RangeError` is a JS built-in — programmer-error class, no framework wrapper.

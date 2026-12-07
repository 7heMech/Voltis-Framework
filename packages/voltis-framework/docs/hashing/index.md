# Hashing

Voltis ships a first-party Hashing module with two distinct surfaces:

- **`Hash`** — password hashing. Slow, one-way, auth-oriented. Backed by a driver registry (Argon2id default, plus bcrypt, scrypt, PBKDF2) with a password normalised to Unicode NFKC, built-in pepper, transparent rehash-on-verify, and optional per-host work-factor calibration. The [Auth module](../auth/index.md) hashes and checks users' passwords through it.
- **`Hasher`** — general-purpose hashing. Fast, deterministic, integrity-oriented. SHA-256/384/512, BLAKE2b, BLAKE3, HMAC, secure random, and a dedicated token-generation API.

Both are static facades — `Hash.make(plaintext)`, `Hasher.sha256(data)` — so they're ergonomic at every call site. The engine behind `Hash` is also DI-injectable as `HashManager` when explicit wiring is preferred.

---

## Why a separate module?

Hashing and **encryption** are different operations: hashing is one-way and deterministic, encryption is two-way and reversible. Voltis keeps them in distinct modules — see [`voltis/encryption`](../encryption/index.md) for the round-trippable counterpart.

Higher-level protections live with what they protect: CSRF with the session, and the security headers with HTTP. None of them shares state with hashing primitives.

---

## At a glance

- Configure hashing in `config/hashing.ts` at your app root (see [Configuration](./configuration.md)).
- Read passwords anywhere via the global `Hash` facade — also exposed as `hash()` for function-style use.
- General-purpose hashing through the static `Hasher` class — pure functions, no DI required.
- Backed by `Bun.password` (libsodium) for Argon2id and bcrypt, `node:crypto` (BoringSSL) for scrypt and PBKDF2, and `@noble/hashes` for BLAKE3.
- Pepper applied via HMAC-SHA512 at the manager boundary — sidesteps bcrypt's 72-byte truncation and is the OWASP-recommended pattern.
- Every error in the family extends `HashingError`, so userland can mount a single catch-all handler.

---

## A quick tour

### Password hashing

```typescript
import { Hash } from 'voltis/hashing';

// Hash + verify
const stored = await Hash.make('hunter2');           // → "$argon2id$v=19$m=65536,t=3,p=1$…"
const valid  = await Hash.verify('hunter2', stored); // → true
const wrong  = await Hash.verify('hunter3', stored); // → false

// Inspect a stored hash
const info = Hash.inspect(stored);
if (info.ok)
{
    console.log(info.value.algorithm);   // "argon2id"
    console.log(info.value.memoryCost);  // 65536
}

// Detect when a stored hash should be regenerated under current params
if (Hash.needsRehash(stored))
{
    const refreshed = await Hash.make('hunter2');
    // …persist refreshed in the DB
}
```

### General-purpose hashing

```typescript
import { Hasher } from 'voltis/hashing';

// Digest with the default algorithm (SHA-256) and encoding (hex)
const digest = Hasher.sha256('hello');
// → "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"

// HMAC with a string key (UTF-8 bytes normalised at the boundary)
const mac = Hasher.hmac('payload', 'secret-key');
const valid = Hasher.verifyHmac('payload', 'secret-key', mac); // timing-safe

// HKDF — derive cryptographically independent keys from a root secret
const signingKey = Hasher.hkdf(rootSecret, 'app.session.signing', 32);

// Tokens — high-entropy + a stored hash to compare against later
const { token, hash } = Hasher.generateToken();
// Send `token` to the user; store `hash` in the DB
const ok = Hasher.verifyToken(token, hash);

// Random primitives
const bytes  = Hasher.randomBytes(32);
const tokenString = Hasher.randomString(32);     // base64url
const uuid   = Hasher.randomUuid();              // UUID v4
const dice   = Hasher.randomInt(1, 7);           // [1, 7) → 1..6
```

---

## Two surfaces, one mental model

The reason `Hash` and `Hasher` are split is that the two use cases have **completely different threat models**:

| Surface  | Use case                                  | Cost per call    | Why                                                            |
| -------- | ----------------------------------------- | ---------------- | -------------------------------------------------------------- |
| `Hash`   | Password hashing                          | ~100–300ms       | Defend low-entropy human passwords against GPU/ASIC attackers. |
| `Hasher` | Integrity, signatures, tokens, randomness | <1ms typical     | Hash already-high-entropy data; expensive work factor is wasted. |

Applying `Hash.make(token)` to a 32-byte random token, for example, would burn ~200ms per verify call without any security benefit — the token is already cryptographic-grade. `Hasher.generateToken()` exists specifically to prevent that footgun.

---

## Module documentation

- [Configuration](./configuration.md) — `config/hashing.ts`, env vars, where each value is used, and DI vs the static facade
- [Password hashing](./passwords.md) — the `Hash` facade in depth: `make`, `verify`, `needsRehash`, `inspect`, `driver()`, and how transparent rehash-on-verify works
- [Drivers](./drivers.md) — the four password drivers (Argon2id, bcrypt, scrypt, PBKDF2), when to pick each, and writing a custom driver
- [Pepper](./pepper.md) — application-wide secret applied via HMAC-SHA512, rotation semantics, where to store it
- [Calibration](./calibration.md) — opt-in per-host Argon2id tuning, how the loop converges, and when it fails loud
- [General-purpose hashing](./hasher.md) — the `Hasher` facade in depth: digesting, encodings, HMAC, BLAKE3, secure random, tokens

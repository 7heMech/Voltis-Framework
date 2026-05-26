# Per-purpose keys (`forPurpose(...)`)

`forPurpose(...)` is the encryption module's mechanism for **derived-key isolation**. Every purpose value gets its own HKDF-derived key from the root `APP_KEY` — payloads encrypted under one purpose cannot be decrypted under another, even though the same `APP_KEY` produced both.

It's the right tool when you want different *kinds* of encrypted data (session cookies, email-verification links, encrypted DB columns) to be **cryptographically independent** so that compromise or analysis of one kind tells an attacker nothing about another.

---

## The mental model

The `APP_KEY` you set in `.env` is never used directly as a cipher key. On every encrypt, the manager runs **HKDF-SHA-256** over the parsed `APP_KEY` with a purpose-specific `info` string to derive the actual key the cipher sees.

The HKDF `info` string namespace:

| Selector | `info` string passed to HKDF |
|---|---|
| Default (no purpose) | `"voltis.encryption:default"` |
| `forPurpose("X")` | `"voltis.encryption:purpose:X"` |

The `purpose:` infix on user-provided values means a user calling `forPurpose("default")` does **not** collide with the default-purpose derivation — they get a key derived from `"voltis.encryption:purpose:default"`, distinct from the framework's `"voltis.encryption:default"`.

HKDF is deterministic — same `APP_KEY` + same `info` always produces the same bytes — so a derived key is repeatable across processes without any coordination.

---

## Basic usage

```typescript
import { Lockbox } from 'voltis/encryption';

// Each purpose gets its own derived key
const verificationToken = await Lockbox.forPurpose('email-verification').encrypt(userId);
const recovered          = await Lockbox.forPurpose('email-verification').decrypt(verificationToken);

const sessionCookie      = await Lockbox.forPurpose('session').encrypt(sessionData);
const sessionRecovered   = await Lockbox.forPurpose('session').decrypt(sessionCookie);
```

The two derived keys (`email-verification` and `session`) are cryptographically independent. A leaked email-verification token tells an attacker nothing about the bytes of any session cookie under the same `APP_KEY`.

---

## The symmetry rule

`forPurpose(...)` enforces strict purpose-symmetry on decrypt — the payload's embedded `purpose` field must equal the bound value, otherwise `TamperedPayloadError` fires **before any cipher work**.

| Encrypt | Decrypt | Outcome |
|---|---|---|
| `Lockbox.forPurpose('A').encrypt(v)` | `Lockbox.forPurpose('A').decrypt(t)` | ✅ Round-trips. |
| `Lockbox.encrypt(v)` | `Lockbox.decrypt(t)` | ✅ Round-trips (both default-purpose). |
| `Lockbox.forPurpose('A').encrypt(v)` | `Lockbox.decrypt(t)` | ❌ `TamperedPayloadError` — payload has `purpose: 'A'`, decrypt expected default. |
| `Lockbox.encrypt(v)` | `Lockbox.forPurpose('A').decrypt(t)` | ❌ `TamperedPayloadError` — payload has no `purpose`, decrypt expected `'A'`. |
| `Lockbox.forPurpose('A').encrypt(v)` | `Lockbox.forPurpose('B').decrypt(t)` | ❌ `TamperedPayloadError` — purpose mismatch. |

This pre-flight check fails fast — the manager rejects the call before deriving a key or running a cipher, so the operational cost of a wrong-purpose decrypt is essentially zero. It's also stricter than the cryptographic guarantee: even if you somehow produced two payloads with matching ciphertext under different purposes (you can't), the purpose-symmetry check would still reject the wrong-purpose decrypt.

---

## Decrypting a payload of unknown purpose

If you're handed a token and don't know which `forPurpose(...)` to apply, use `Lockbox.inspect(token)` to read the purpose without decrypting:

```typescript
import { Lockbox } from 'voltis/encryption';

const inspectResult = Lockbox.inspect(token);
if (!inspectResult.ok) {
    throw inspectResult.error;
}

const { purpose } = inspectResult.value;

const decrypted = purpose === null
    ? await Lockbox.decrypt(token)
    : await Lockbox.forPurpose(purpose).decrypt(token);
```

The pattern is mostly useful for tooling — migration scripts, payload inspectors, debug endpoints. Normal application code knows which purpose it's working with at the call site.

---

## Combining with `driver(...)`

The selectors are chainable in either order, immutable in both. Both calls below produce the same payload:

```typescript
import { Lockbox, EncryptionAlgorithm } from 'voltis/encryption';

const a = await Lockbox.driver(EncryptionAlgorithm.Aes128Gcm).forPurpose('email').encrypt(value);
const b = await Lockbox.forPurpose('email').driver(EncryptionAlgorithm.Aes128Gcm).encrypt(value);
```

Each chain call returns a fresh `BoundLockbox` rather than mutating the previous one, so a `BoundLockbox` you've captured into a variable isn't affected by later chain calls off it:

```typescript
const emailBox = Lockbox.forPurpose('email');

// emailBox stays bound to ('email', default-driver).
// This produces a sibling — does not mutate emailBox.
const adminEmailBox = emailBox.forPurpose('admin-email');

await emailBox.encrypt(value);       // → purpose: 'email'
await adminEmailBox.encrypt(value);  // → purpose: 'admin-email'
```

---

## `forPurpose` vs AAD — which to use?

Both bind a payload to "something" so wrong-context decrypts fail. They solve different problems and frequently combine.

| | `forPurpose(...)` | AAD (`options.aad`) |
|---|---|---|
| What it isolates | A *kind* of data (session, verification, encrypted column) | A *specific instance* of a kind (user 5's session, row 42's column) |
| Mechanism | Different HKDF-derived key per purpose | Bytes mixed into the cipher's auth tag |
| Granularity | One key per purpose string | One auth-tag binding per encrypted payload |
| What changes if the value differs | Different derived key — entirely separate ciphertext space | Same key, different tag computation |
| Typical lifecycle | Set once per system design, rarely changes | Recomputed per encrypt/decrypt from per-instance context |
| Carried in the envelope | Yes — `purpose` field | No — caller passes it back at decrypt time |

**Use both together** when you have both a kind and an instance:

```typescript
// Kind: "session". Instance: this user.
const cookie = await Lockbox
    .forPurpose('session')
    .encrypt(sessionData, { aad: `user:${userId}` });

// Decrypt — both must match.
const recovered = await Lockbox
    .forPurpose('session')
    .decrypt(cookie, { aad: `user:${userId}` });
```

The cookie now requires both:
- The right derived key (only `forPurpose('session')` matches), and
- The right user-AAD (only the matching `user:N` matches).

A leaked cookie can't be replayed under a different purpose (wrong key) nor by a different user (wrong AAD).

---

## Picking purpose names

A purpose name is a stable string identifier you pick once and live with. There are no hard rules, but a few conventions that age well:

- **Hyphenate to namespace.** `email-verification`, `password-reset-link`, `webhook-signature`. Reads cleanly and stays grep-able.
- **Match the lifecycle**, not the cipher choice. `session` (lifecycle), not `aes-256-gcm` (cipher). The cipher is `driver(...)` territory; the purpose names *what the encryption is for*.
- **Keep them short and lowercase.** They end up in every payload envelope; bloating the string costs bytes per payload at scale.
- **Don't put PII or secrets in the purpose.** The purpose ends up in the (unencrypted) envelope `purpose` field. `user-${id}` is a smell — use AAD for that.

Changing a purpose name is a wire-format change for *that purpose only* — old payloads encrypted under the old name keep decrypting under the old name, but new code that switched to the new name produces incompatible payloads. Treat purpose strings as carefully as you treat config keys.

---

## What rotation does to purposes

Per-purpose keys are derived from the current `APP_KEY`. When `APP_KEY` rotates, every derived key for every purpose rotates with it — the `kid` embedded in each payload identifies the **root key** that produced it, regardless of purpose.

That means:

- `Lockbox.forPurpose('email').encrypt(value)` under `APP_KEY = A` is decryptable later (when `APP_KEY = B` and `A` lives in `APP_PREVIOUS_KEYS`) by `Lockbox.forPurpose('email').decrypt(token)` — the manager sees the payload's kid points at `A`, re-derives the `email`-purpose key from `A`, and the auth tag verifies.
- No purpose is exempt from `APP_KEY` rotation. Compromise of `APP_KEY` rotates **every** derived key.

See [Key rotation](./key-rotation.md) for the operator workflow.

---

## Derived-key caching

The manager keeps a small bounded LRU of derived keys keyed by `(kid, purpose, length)`. HKDF is microseconds-fast so the cache is an ergonomic optimisation rather than a hot-path necessity; the bound (256 entries) exists to protect against pathological "every message uses a new purpose" abuse from leaking memory.

This is invisible to userland — the cache only matters if you're writing a stress test that deliberately churns through millions of unique purposes per process. Real usage has a handful of purposes per app.

---

## Related

- [The Lockbox facade](./lockbox.md) — `Lockbox.forPurpose(...)` and the rest of the encrypt/decrypt API.
- [AAD](./aad.md) — instance-level binding, often combined with purposes.
- [Key rotation](./key-rotation.md) — how purposes interact with `APP_KEY` rotation.
- [Wire format](./wire-format.md) — how `purpose` appears in the envelope and what gets bound into the auth tag.

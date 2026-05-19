# Pepper

A **pepper** is an application-wide secret applied to every password before any driver sees it. Unlike a salt (which is per-password and stored alongside the hash), a pepper is global, secret, and stored *outside* the database — typically in env or a KMS.

The defence layer it adds: if your password column leaks, an attacker still cannot crack the hashes without also knowing the pepper. Salts defeat rainbow tables; peppers defeat database-only compromises.

---

## How it works in Voltis

The Hashing module applies the pepper via **HMAC-SHA256** at the manager boundary, before the driver receives the input:

```
preparedInput = HMAC-SHA256(key = pepper, message = utf8(password))
storedHash    = driver.make(preparedInput)
```

A zero-length pepper disables the layer — the driver receives the UTF-8 bytes of the plaintext directly.

### Why HMAC-SHA256, not concatenation

Naive `pepper + password` concatenation has subtle issues:

- bcrypt truncates the input at 72 bytes. A long pepper plus a short password could push past the boundary and lose entropy.
- Argon2id and other algorithms have their own input handling quirks (max-input limits, padding behaviour).
- String concatenation invites encoding ambiguity — "is this UTF-8 or Latin-1?" — which can produce different bytes across environments.

HMAC-SHA256 normalises every password to exactly 32 bytes regardless of length, sidesteps every truncation rule, and is the OWASP-recommended construction. It also has the useful property that the pepper can never be recovered from the HMAC output, even if both the password and the digest are known to the attacker.

### Pepper application is uniform across every driver

The HMAC step happens once, at the boundary every `Hash.make` and `Hash.verify` call passes through, *before* any driver is invoked. All four drivers receive the same prepared-input shape regardless of which one is configured as the default — there's no "pepper-aware driver" to write, and switching algorithms doesn't change how peppering works.

The pepper is loaded from `config('hashing.pepper')` once at boot; a zero-length value short-circuits to UTF-8 bytes of the plaintext directly.

---

## Where to store the pepper

| Environment | Storage                                                |
| ----------- | ------------------------------------------------------ |
| Development | `.env` file (gitignored)                               |
| Staging     | Deploy-platform secret manager (Fly Secrets, Vercel env, etc.) |
| Production  | Cloud KMS or a dedicated secrets vault                 |

**Never commit the pepper.** The default `.gitignore` ignores `.env` and `.env.*.local`; `.env.example` is the right place to document the variable name but should leave the value empty.

```bash
# .env (gitignored — real value here)
APP_HASH_PEPPER=PhKJuZPSkcMqASAcvyKySoUar_Sm_-OZzbqJh4jXA3tm36fBB9b06EN9Qu0GUUaK

# .env.example (committed — documents the var, no value)
APP_HASH_PEPPER=
```

The flow into the framework: `env('APP_HASH_PEPPER')` inside `config/hashing.ts` lands the value in the global config tree under `hashing.pepper`, which the `HashManager` constructor reads at boot.

---

## Generating a pepper

A pepper needs enough entropy to resist offline brute-force — 32+ bytes (256 bits) is the minimum, 48+ bytes is comfortable. The framework's own `Hasher.randomString` produces base64url-encoded output that's safe in env files and URLs:

```typescript
import { Hasher } from 'voltis/hashing';

// 48 bytes -> 64 base64url chars; 384 bits of entropy.
const pepper = Hasher.randomString(48);
```

Generate it **once per environment** and pin the value. Three separate peppers (dev, staging, production) is sensible; rotating one independently is fine.

A quick CLI one-liner:

```bash
bun -e "import('voltis/hashing').then(m => console.log(m.Hasher.randomString(48)))"
```

---

## Rotation semantics

**Rotating the pepper invalidates every existing password hash.**

That's by design: the pepper's whole purpose is to remain unknown to an attacker who has compromised the database. If you could rotate it without invalidating hashes, the property would not hold (a leak of the new pepper would be equally damaging to old hashes).

Rotation is therefore a deliberate operation — typically a "force all users to reset password" event. Reasons you might do it:

- Strong suspicion the previous pepper leaked (e.g. a compromised backup, an ex-employee with the value).
- A formal periodic-rotation policy (rare; static peppers are not the same as session secrets).
- Major version migration where you want a clean break.

Most apps will never rotate their pepper. Treat it like a long-lived signing key, not a session token.

---

## What rotation actually looks like in the framework

Today there's no built-in rotation path because the auth module doesn't exist yet. When it lands, the pattern will be:

1. Operator generates a new pepper, stores it as `APP_HASH_PEPPER` (replacing the old value).
2. App boots with the new pepper.
3. Every `Hash.verify()` call against an existing hash returns `false` — because the HMAC-input differs from what produced the stored hash.
4. The auth layer surfaces "incorrect password" to the user, who then resets via the standard reset-token flow.
5. The reset flow's final `Hash.make(newPassword)` writes a fresh hash under the new pepper.

Some deployments will want a "dual-pepper" period where verify tries the new pepper first and falls back to the old. That isn't part of the framework today; if you need it, the path forward is a thin wrapper around `HashManager` that holds two pepper buffers. The primitives in this module don't preclude it.

---

## Disabling the pepper

Setting `pepper: ''` (or leaving `APP_HASH_PEPPER` unset, which defaults to empty) **disables the pepper layer** — the driver receives the raw UTF-8 password bytes.

This is the path the framework defaults take and is fine for local dev / tests. In production, set a real pepper. The implementation cost is one HMAC-SHA256 call per `make`/`verify` (sub-millisecond) and the security gain is substantial.

---

## What pepper does **not** replace

- **Salt** — still per-password, still automatic, still embedded in the PHC string. The pepper layer sits *before* the driver; the driver still generates a fresh random salt. Both protect against different attack vectors and the framework uses both.
- **Work factor** — Argon2id `memoryCost`/`timeCost`, bcrypt `rounds`, scrypt `cost`, PBKDF2 `iterations` all still matter. The pepper is a defence-in-depth layer; it does not let you skimp on parameters.
- **TLS / secure storage** — the pepper is in your env or KMS, not on the wire. Standard production transport security still applies.

Pepper + salt + strong work factor + TLS is the full defence stack. Voltis ships pepper + salt + strong defaults out of the box; the rest is up to your deployment.

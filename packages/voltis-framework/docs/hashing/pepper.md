# Pepper

A **pepper** is an application-wide secret applied to every password before any driver sees it. Unlike a salt (which is per-password and stored alongside the hash), a pepper is global, secret, and stored *outside* the database — typically in env or a KMS.

The defence layer it adds: if your password column leaks, an attacker still cannot crack the hashes without also knowing the pepper. Salts defeat rainbow tables; peppers defeat database-only compromises.

---

## How it works in Voltis

The Hashing module applies the pepper via **HMAC-SHA512** at the manager boundary, before the driver receives the input. The password is first normalised to Unicode NFKC, unless normalisation is turned off ([Passwords — A password is normalised before it is hashed](./passwords.md#a-password-is-normalised-before-it-is-hashed)), and the pepper is applied to that text:

```
preparedInput = HMAC-SHA512(key = pepper, message = utf8(NFKC(password)))
storedHash    = driver.make(preparedInput)
```

A zero-length pepper disables the layer — the driver receives the UTF-8 bytes of the normalised password directly.

### Why HMAC at all (not concatenation)

Naive `pepper + password` concatenation has subtle issues:

- bcrypt truncates the input at 72 bytes. A long pepper plus a short password could push past the boundary and lose entropy.
- Argon2id and other algorithms have their own input handling quirks (max-input limits, padding behaviour).
- String concatenation invites encoding ambiguity — "is this UTF-8 or Latin-1?" — which can produce different bytes across environments.

HMAC normalises every password to a fixed-size buffer regardless of length, sidesteps every truncation rule, and is the OWASP-recommended construction. It also has the useful property that the pepper can never be recovered from the HMAC output, even if both the password and the digest are known to the attacker.

### Why SHA-512 specifically (not SHA-256)

The HMAC uses **SHA-512**, producing a 64-byte prepared-input buffer. The reasoning matches the framework's choice for `Hasher.generateToken` and is operational, not security-driven:

- **Speed on 64-bit platforms.** SHA-512 operates on 64-bit words natively, so on Bun (64-bit) HMAC-SHA512 is typically ~1.3–1.6× faster than HMAC-SHA256 despite the larger output. The pepper HMAC runs once per `make` / `verify` call — sub-millisecond either way, but consistent with the rest of the module's choices.
- **Compliance optics.** Some audit frameworks mandate "largest available SHA-2 digest"; SHA-512 satisfies that prescription cleanly without requiring a separate HMAC primitive.

**HMAC-SHA512 is not cryptographically stronger than HMAC-SHA256 for this use case.** HMAC-SHA256 with a properly-sized pepper already offers ~128-bit forgery resistance — well beyond any practical attack. The pepper's protection comes from the *secret value being unknown to the attacker*, not from the HMAC algorithm's output size. Either digest would be safe; SHA-512 is the marginally better technical default for our 64-bit runtime and audit posture.

The 64-byte HMAC output is still well under bcrypt's 72-byte truncation boundary (the original reason for normalising at all), so the security property the pepper layer was designed around — "no driver-side input handling quirk can corrupt the prepared input" — holds unchanged.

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

The flow into the framework: `env('APP_HASH_PEPPER')` inside `config/hashing.ts` lands the value in the global config tree under `hashing.pepper`, which the framework reads at boot.

---

## Losing the pepper is catastrophic — back it up

**If you lose your production pepper, every password hash in your database becomes unverifiable. Users cannot sign in. There is no recovery short of forcing every user through password reset.**

This is the same destructive property that makes the pepper a real defence layer: the HMAC-SHA512 input to every stored hash depends on the pepper, and the algorithm is one-way by design. Knowing the password but not the pepper gives an attacker the same problem you'd have — a hash they cannot reproduce. That's the point. It also means the operational discipline around the pepper has to match.

### What "losing it" actually looks like

Common ways production peppers get lost in the wild:

- **Single source of truth deleted.** Pepper lived only in one engineer's `.env` file or a single Vercel/Fly secret slot. That env got wiped during a redeploy / account migration / typo in a CLI command.
- **KMS or vault key rotation went wrong.** The wrapping key for the pepper was rotated, the wrapped pepper wasn't re-wrapped under the new key, and the original key is gone.
- **Backups didn't include the secret store.** The DB has months of backups; the secret store has none.
- **Pepper was generated as a "temporary dev value", then the production env was copied from dev and the placeholder shipped — followed by someone "cleaning up" the placeholder months later, thinking it was unused.**

The DB backup alone is not enough. Once the pepper is gone, the database is a wall of unverifiable bytes.

### Minimum operational baseline

Treat the pepper exactly like a long-lived signing key:

1. **Store the canonical value in a secret manager with redundant backups.** AWS Secrets Manager, GCP Secret Manager, HashiCorp Vault, Doppler, 1Password Secrets Automation — anything with versioning and recovery. Not a single env var on a single host.
2. **Verify the secret manager has cross-region replication / point-in-time recovery enabled.** A single-region secret store with no versioning is a single point of failure.
3. **Document who can read the pepper and how.** A runbook entry covering "if every laptop in the office vanished today, how does the on-call engineer recover production secrets?" — if there's no answer, you're at risk.
4. **Test the recovery path.** Spinning up a staging environment from cold backups and confirming the staging pepper is reachable is the cheapest way to find out your recovery story is broken before it matters.
5. **Never store the pepper inline in `config/hashing.ts`.** The pattern in this doc — `env('APP_HASH_PEPPER')` reading from a secret-managed env var — keeps the value out of source control and out of build artefacts.

### If the pepper is genuinely lost

There is no clever recovery. The hashes in your database are mathematically derived from the lost pepper and cannot be cracked back into something verifiable. The realistic recovery sequence is:

1. **Generate a new pepper** (see [Generating a pepper](#generating-a-pepper) below) and deploy it.
2. **Every stored hash now fails to verify,** so nobody can sign in with their password: a sign-in is answered as a wrong password is.
3. **Have every user reset their password.** The forgotten-password page works as it always does, and your own code can send each user a reset link with `Passwords.sendResetLink()` ([Passwords](../auth/passwords.md)). The reset hashes the new password under the new pepper.
4. **Communicate clearly with users** about why they need to reset. "Security maintenance" is the honest framing; pretending it's a routine action will erode trust if anyone notices.

This is the **same operational sequence as a deliberate pepper rotation** (see [Rotation semantics](#rotation-semantics) below). The difference is rotation is planned; loss is forced. Either way, the user-facing flow is the same.

### Why this matters more than it might first appear

If you're storing only password hashes (not encrypted user data), losing the pepper is *recoverable* via the reset flow — annoying but not fatal. If you also use the pepper or related secrets for any other application-encrypted column in the DB (the [Encryption module](../encryption/index.md)'s territory), losing the pepper destroys that data with no reset analogue. **Keep peppers and encryption keys in the same operational backup discipline from day one** — even if your app doesn't yet have anything in the second category.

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

There is no rotation path that keeps existing passwords working. Rotating the pepper looks like this:

1. Operator generates a new pepper, stores it as `APP_HASH_PEPPER` (replacing the old value).
2. App boots with the new pepper.
3. Every `Hash.verify()` call against an existing hash returns `false` — because the HMAC-input differs from what produced the stored hash.
4. A sign-in is answered as a wrong password is, and the person resets their password through the reset flow ([Passwords](../auth/passwords.md)).
5. `Passwords.reset()` writes a fresh hash under the new pepper.

Some deployments will want a "dual-pepper" period where verify tries the new pepper first and falls back to the old. That isn't part of the framework today; if you need it, the path forward is a thin wrapper around `HashManager` that holds two pepper buffers. The primitives in this module don't preclude it.

---

## Disabling the pepper

Setting `pepper: ''` (or leaving `APP_HASH_PEPPER` unset, which defaults to empty) **disables the pepper layer** — the driver receives the raw UTF-8 password bytes.

This is the path the framework defaults take and is fine for local dev / tests. In production, set a real pepper. The implementation cost is one HMAC-SHA512 call per `make`/`verify` (sub-millisecond) and the security gain is substantial.

---

## What pepper does **not** replace

- **Salt** — still per-password, still automatic, still embedded in the PHC string. The pepper layer sits *before* the driver; the driver still generates a fresh random salt. Both protect against different attack vectors and the framework uses both.
- **Work factor** — Argon2id `memoryCost`/`timeCost`, bcrypt `rounds`, scrypt `cost`, PBKDF2 `iterations` all still matter. The pepper is a defence-in-depth layer; it does not let you skimp on parameters.
- **TLS / secure storage** — the pepper is in your env or KMS, not on the wire. Standard production transport security still applies.

Pepper + salt + strong work factor + TLS is the full defence stack. Voltis ships pepper + salt + strong defaults out of the box; the rest is up to your deployment.

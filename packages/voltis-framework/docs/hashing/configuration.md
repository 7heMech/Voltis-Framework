# Hashing — Configuration

Hashing is configured through `config/hashing.ts` at the root of your application. The framework reads the full tree at boot and constructs the drivers, manager, and bound `Hash` facade from it.

If the file is missing or any required key is absent, the framework fails loud at boot with `HashingConfigMissingError` — no silent defaults.

---

## The config file

A complete `config/hashing.ts` from the userland template:

```typescript
import { env } from 'voltis/config';
import { HashAlgorithm, type HashingConfigShape } from 'voltis/hashing';

export const hashingConfig: HashingConfigShape = {
    // argon2id | bcrypt | scrypt | pbkdf2
    default: env<HashAlgorithm>('APP_HASH_DRIVER', HashAlgorithm.Argon2id),

    // Application-wide pepper (HMAC-SHA512 key). Empty string = disabled.
    // STRONGLY RECOMMENDED in production. Generate ONCE per environment
    // and pin — rotating invalidates every existing password hash.
    pepper: env<string>('APP_HASH_PEPPER', ''),

    // true rewrites every password into Unicode NFKC before it is hashed
    // or checked, so a password typed on two devices is one password.
    // Decide it before the first password is stored.
    normalisePasswords: true,

    argon2id: {
        memoryCost: 65536,    // KiB; OWASP minimum is 19456.
        timeCost: 3,          // Iterations.
        // Parallelism is pinned internally at 1 — Bun.password does
        // not expose the option. See drivers.md for the rationale.

        calibrate: {
            enabled: env<boolean>('APP_HASH_CALIBRATE', false),
            targetMs: 200,
            maxMemoryMb: 64,
        },
    },

    bcrypt: {
        rounds: 12,           // Each +1 doubles work. ≥10 in production.
    },

    scrypt: {
        cost: 16384,          // N (must be a power of two).
        blockSize: 8,         // r.
        parallelisation: 1,   // p.
        keyLength: 64,        // bytes.
    },

    pbkdf2: {
        iterations: 210_000,  // OWASP 2023 recommendation for SHA-512 (use 600_000 with 'sha256').
        keyLength: 32,
        digest: 'sha512',     // sha256 | sha384 | sha512.
    },

    /**
     * Whether Hasher.md5 / Hasher.sha1 (and HMAC-MD5/HMAC-SHA1) log
     * a one-shot warning the first time each is used per process.
     */
    legacyWarnings: env<boolean>('APP_HASH_LEGACY_WARN', true),
};
```

---

## Environment variables

Declared in `env.schema.ts` so they're typed, validated, and coerced at boot:

```typescript
APP_HASH_DRIVER: {
    type: 'enum',
    values: ['argon2id', 'bcrypt', 'scrypt', 'pbkdf2'] as const,
    default: 'argon2id',
},
APP_HASH_PEPPER:      { type: 'string',  optional: true },
APP_HASH_CALIBRATE:   { type: 'boolean', default: false },
APP_HASH_LEGACY_WARN: { type: 'boolean', default: true  },
```

| Variable               | Purpose                                                      | Default     |
| ---------------------- | ------------------------------------------------------------ | ----------- |
| `APP_HASH_DRIVER`      | Default driver used by new `Hash.make` calls.                | `argon2id`  |
| `APP_HASH_PEPPER`      | Application-wide pepper (32+ chars recommended).             | *unset*     |
| `APP_HASH_CALIBRATE`   | Opt-in per-host Argon2id calibration on boot.                | `false`     |
| `APP_HASH_LEGACY_WARN` | One-shot warning for MD5 / SHA-1 usage.                      | `true`      |

Never read `process.env` directly — every value flows through `env()` inside `config/hashing.ts` and is then read everywhere else via `config('hashing.*')`.

---

## Required keys

The framework validates the following keys at boot before constructing any driver. Missing any one of them throws `HashingConfigMissingError` with a message pointing at `config/hashing.ts`:

- `hashing.default`
- `hashing.pepper`
- `hashing.argon2id`
- `hashing.bcrypt`
- `hashing.scrypt`
- `hashing.pbkdf2`
- `hashing.legacyWarnings`

The validator targets the *driver-level* keys rather than every leaf. Once `hashing.argon2id` exists and is typed, the `Argon2idDriver` constructor reads `memoryCost` / `timeCost` from it under the `Argon2idConfig` shape — leaf-level misconfiguration shows up as a TypeScript error in your editor before the file ever loads.

---

## Enforced security minimums

In addition to checking *presence*, the framework refuses to construct a driver under work-factor parameters below documented security floors — or under values that violate structural invariants the algorithm requires. A misconfigured iteration count, rounds value, or non-power-of-two scrypt cost should surface as a boot error pointing at the offending key, not as the first hash being silently weak or as an opaque `node:crypto` runtime error. The check fires inside `HashingFrameworkModule.register()` (before any driver is constructed).

Two distinct error types depending on the failure mode:

- **`HashingConfigBelowMinimumError`** — the value is present but **below a numeric security floor**. Fix: raise the value.
- **`HashingConfigInvalidError`** — the value is present and possibly above any floor, but **violates a structural invariant** (e.g. `scrypt.cost` must be a power of two). Fix: choose a different value entirely.

### Numeric floors (`HashingConfigBelowMinimumError`)

| Key                                            | Minimum                                 | Source                                                          |
| ---------------------------------------------- | --------------------------------------- | --------------------------------------------------------------- |
| `hashing.pbkdf2.iterations` (digest `sha256`)  | `600_000`                               | OWASP 2023 minimum for PBKDF2-HMAC-SHA256                       |
| `hashing.pbkdf2.iterations` (digest `sha384`)  | `600_000`                               | OWASP 2023 minimum for PBKDF2-HMAC-SHA384                       |
| `hashing.pbkdf2.iterations` (digest `sha512`)  | `210_000`                               | OWASP 2023 minimum for PBKDF2-HMAC-SHA512                       |
| `hashing.bcrypt.rounds`                        | `10`                                    | Practical industry baseline (template default is `12`)          |
| `hashing.scrypt.cost`                          | `16384` (`2^14`)                        | RFC 7914 §2 interactive baseline                                |

PBKDF2's floor is digest-specific because SHA-512 needs fewer iterations than SHA-256 to hit the same target hash duration (SHA-512 is more expensive per iteration on 64-bit CPUs). If you change `hashing.pbkdf2.digest`, the enforced minimum changes with it.

### Structural invariants (`HashingConfigInvalidError`)

| Key                              | Requirement              | Why                                                                                                              |
| -------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `hashing.scrypt.cost`            | must be a power of two   | The PHC scrypt format encodes `cost` as `log2(N)`; `node:crypto.scrypt` also rejects non-PoT values at runtime. |
| `hashing.normalisePasswords`     | `true` or `false`, when present | A value such as `"false"` would otherwise read as on. Left out, it is `true`. |

Argon2id static-config floor (memory / time / parallelism) is intentionally not in either table — Argon2id's security minimum is enforced inside `Calibrator` (see [Calibration](./calibration.md)), and the userland template ships well above any plausible floor.

Both error types extend `HashingError`, so a single `{ exceptions: [HashingError], handler: ... }` mapping on the userland HttpKernel catches the missing-key, below-minimum, and invalid-structural cases through prototype-chain dispatch.

### Parser-side defence: upper bounds on parsed PHC parameters

Separate from boot-time *config* validation, the framework's `PhcStringParser` also enforces **upper bounds** on numeric parameters when parsing any stored PHC string — not just the ones the framework produced. This is defence-in-depth against DoS via crafted PHC input that reaches `Hash.verify` / `Hash.inspect` (e.g. an API endpoint accepting a hash from a request body, a session/cookie path that round-trips a stored hash, an admin debug surface).

Without a ceiling, a crafted input like `$argon2id$v=19$m=9999999999,t=999999,p=1$<salt>$<hash>` would parse successfully and reach `Bun.password.verify`, which would attempt to allocate ~10 GiB of memory per request.

| Parameter                       | Upper bound        | Headroom over realistic use                                |
| ------------------------------- | ------------------ | ---------------------------------------------------------- |
| Argon2id `m` (KiB)              | `4_194_304` (4 GiB) | ~64× OWASP's largest recommended tuple (64 MiB)            |
| Argon2id `t`                    | `1024`             | ~200× OWASP's tuples (t ≤ 5)                               |
| Argon2id `p`                    | `64`               | Well above what `Bun.password.hash` / libsodium emit       |
| scrypt `r` (blockSize)          | `32`               | 4× RFC 7914 baseline (r=8)                                 |
| scrypt `p` (parallelisation)    | `64`               | Mirrors Argon2id `p` cap                                   |

scrypt's `N` (cost) is implicitly bounded by the existing `log2N ≤ 31` check; no separate constant. Crossing any of these returns `InvalidHashFormatError` from the parser, so the existing "Hash.verify returns false on malformed input, never throws" contract is preserved — the manager and drivers see the same parse-failure signal they already handle.

---

## Where each value is used

| Config key                                                  | Effect                                                                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `hashing.default`                                           | Picks the algorithm `Hash.make()` produces. `Hash.needsRehash()` also flags every stored hash from a different algorithm for upgrade. |
| `hashing.normalisePasswords`                                | Whether `Hash.make()` and `Hash.verify()` normalise a password to Unicode NFKC first. A call's `{ normalise: false }` overrides it for that call ([Passwords](./passwords.md#a-password-is-normalised-before-it-is-hashed)). Changing it after passwords are stored stops some of them verifying. |
| `hashing.pepper`                                            | Applied via HMAC-SHA512 to every password, after it is normalised, before any driver runs. Empty string disables the layer. |
| `hashing.argon2id.{memoryCost,timeCost}`                    | Work-factor settings for Argon2id `Hash.make()`.                                                   |
| `hashing.argon2id.calibrate.{enabled,targetMs,maxMemoryMb}` | Controls the opt-in per-host Argon2id calibration loop that runs on boot.                       |
| `hashing.bcrypt.rounds`                                     | bcrypt cost factor. Each `+1` doubles work.                                                     |
| `hashing.scrypt.{cost,blockSize,parallelisation,keyLength}` | scrypt parameters (`N`, `r`, `p`, derived key length).                                          |
| `hashing.pbkdf2.{iterations,keyLength,digest}`              | PBKDF2 iteration count, derived key length, and inner HMAC digest.                              |
| `hashing.legacyWarnings`                                    | Whether `Hasher.md5` / `Hasher.sha1` log a one-shot warning the first time they are used per process. |

---

## DI injection vs the static facade

The `HashManager` is exposed in two ways. Both reach the same instance:

```typescript
// Static facade (the canonical pattern — what most call sites will use)
import { Hash } from 'voltis/hashing';
const stored = await Hash.make('password');

// Constructor injection — when explicit dependency wiring is preferred
import { HashManager } from 'voltis/hashing';
export class PinChecker
{
    public constructor(private readonly hashManager: HashManager) {}

    public async matches(submittedPin: string, storedHash: string): Promise<boolean>
    {
        return await this.hashManager.verify(submittedPin, storedHash);
    }
}
```

The two surfaces share state — calling `Hash.calibrate(...)` from one path mutates the same driver instance the other path reads from.

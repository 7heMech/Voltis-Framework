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

    // Whether Hasher.md5 / Hasher.sha1 (and HMAC-MD5/HMAC-SHA1) emit
    // a one-shot console.warn the first time each is used per process.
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

## Where each value is used

| Config key                                                  | Effect                                                                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `hashing.default`                                           | Picks the algorithm `Hash.make()` produces. `Hash.needsRehash()` also flags every stored hash from a different algorithm for upgrade. |
| `hashing.pepper`                                            | Applied via HMAC-SHA512 to every plaintext before any driver runs. Empty string disables the layer. |
| `hashing.argon2id.{memoryCost,timeCost}`                    | Work-factor knobs for Argon2id `Hash.make()`.                                                   |
| `hashing.argon2id.calibrate.{enabled,targetMs,maxMemoryMb}` | Controls the opt-in per-host Argon2id calibration loop that runs on boot.                       |
| `hashing.bcrypt.rounds`                                     | bcrypt cost factor. Each `+1` doubles work.                                                     |
| `hashing.scrypt.{cost,blockSize,parallelisation,keyLength}` | scrypt parameters (`N`, `r`, `p`, derived key length).                                          |
| `hashing.pbkdf2.{iterations,keyLength,digest}`              | PBKDF2 iteration count, derived key length, and inner HMAC digest.                              |
| `hashing.legacyWarnings`                                    | Whether `Hasher.md5` / `Hasher.sha1` emit a one-shot `console.warn` the first time they are used per process. |

---

## DI injection vs the static facade

The `HashManager` is exposed in two ways. Both reach the same instance:

```typescript
// Static facade (the canonical pattern — what most call sites will use)
import { Hash } from 'voltis/hashing';
const stored = await Hash.make('password');

// Constructor injection — when explicit dependency wiring is preferred
import { HashManager } from 'voltis/hashing';
export class AuthService
{
    public constructor(private readonly hashManager: HashManager) {}

    public async login(plaintext: string, storedHash: string): Promise<boolean>
    {
        return await this.hashManager.verify(plaintext, storedHash);
    }
}
```

The two surfaces share state — calling `Hash.calibrate(...)` from one path mutates the same driver instance the other path reads from.

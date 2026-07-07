# Configuration

The Encryption module reads from two places:

- **`config/app.ts`** — `APP_KEY` (mandatory root secret) and `APP_PREVIOUS_KEYS` (rotation list). These are application identity, not encryption settings, so they live with the rest of the `app.*` namespace.
- **`config/encryption.ts`** — default cipher and per-driver tunables.

Both are wired through `env.schema.ts` so the underlying environment variables are typed and validated at boot.

---

## Environment variables

A fresh `create-voltis` app ships with these three entries in `env.schema.ts`:

```typescript
// env.schema.ts
APP_KEY:           { type: 'string' },                       // required, no default
APP_PREVIOUS_KEYS: { type: 'string', default: '' },          // optional
APP_CIPHER: {
    type: 'enum',
    values: ['aes-256-gcm', 'aes-128-gcm', 'chacha20-poly1305', 'aes-256-cbc'] as const,
    default: 'aes-256-gcm',
},
```

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `APP_KEY` | yes | — | The root application secret. Every derived key is HKDF'd from this. Missing or empty → boot fails. |
| `APP_PREVIOUS_KEYS` | no | `''` | Comma-separated list of rotated-out `APP_KEY` values, for transparent decrypt of older payloads. |
| `APP_CIPHER` | no | `aes-256-gcm` | Default cipher used by `Lockbox.encrypt`. Old payloads keep decrypting under their original algorithm regardless. |

### Generating an `APP_KEY`

A valid `APP_KEY` is the literal prefix `base64:` followed by 32 bytes of high-entropy random material, base64-encoded. The whole string is what goes in `.env`.

The CLI writes one for you — it runs before the app is bootable, precisely because a fresh app has no key yet:

```bash
bun voltis key:generate            # writes APP_KEY into .env
bun voltis key:generate --show     # prints a key without writing anything
```

See [Key management](../console/key-management.md) for the guardrails (existing keys are never overwritten silently) and the `key:rotate` counterpart. To generate a value by hand instead:

```bash
bun -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"
# → base64:Xh7Y3kS2QmL9pVnJ4Zg5Wd8Tc1Rj6BqEvHsKa0FxOiU=
```

Put the whole `base64:...` string (including the prefix) in `.env`:

```bash
# .env
APP_KEY=base64:Xh7Y3kS2QmL9pVnJ4Zg5Wd8Tc1Rj6BqEvHsKa0FxOiU=
```

> **The `base64:` prefix is mandatory.** It makes the encoding explicit at the call site and leaves room for future prefixes (`hex:`, `kms:...`) to ship without breaking existing keys. Without it, boot fails with `InvalidKeyFormatError` naming the missing prefix.

### Validation rules at boot

`KeyManager.parseAppKey` enforces the following — failure throws `InvalidKeyFormatError` with a stable `reason`:

| Rule | `reason` string |
|---|---|
| Non-empty string | `"key value is empty"` |
| Starts with `base64:` | `` "missing 'base64:' prefix" `` |
| Base64 portion is non-empty | `"base64 portion is empty"` |
| Base64 decodes cleanly | `"base64 portion could not be decoded"` |
| No illegal characters (round-trip check) | `"base64 portion contains illegal characters"` |
| Decodes to exactly 32 bytes | `"decoded key must be exactly 32 bytes (got <N>)"` |

The original key value is **never** included in any error message — that would surface secret material to any handler that prints the error.

#### Accepted alphabets — standard base64 and base64url

The `base64:` prefix accepts **either** the standard base64 alphabet (`+/`) **or** the URL-safe base64url alphabet (`-_`). Standard base64 remains the **canonical** form — that's what `.env.example`, the docs examples, and the recommended generation commands all produce — but base64url input is normalised at the parser boundary, so values produced by tools that default to base64url (some modern JOSE/JWT-influenced libraries, `crypto.randomBytes(32).toString('base64url')`) are accepted without manual conversion.

The two alphabets are cryptographically equivalent — they encode the same bytes, just with different transport characters. Internally Voltis works at the byte level throughout (`kid` is a SHA-256 over the decoded bytes; HKDF derives from the bytes; rotation lookup is byte-keyed), so the alphabet choice at input has zero security or behavioural impact downstream. Two values encoding the same 32 bytes — one with `+/`, one with `-_` — produce identical kids, derive identical keys, and decrypt each other's data interchangeably.

Trailing `=` padding is optional (RFC 4648 §3.2) — padded and unpadded inputs both work.

If you want to generate a key, use the canonical standard-base64 form:

```bash
bun -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"
```

If your tooling produced base64url output and you'd prefer the canonical form in your env file, swap the alphabet manually with `tr -- '-_' '+/'` — but you don't have to; the parser will accept it as-is.

### `APP_PREVIOUS_KEYS` format

A comma-separated list of `base64:...` entries. Whitespace around entries is trimmed; trailing commas are tolerated; empty entries are skipped:

```bash
APP_PREVIOUS_KEYS=base64:OldA...=,base64:OldB...=
```

Each entry must satisfy the same `base64:` + 32-byte rules as `APP_KEY`. Boot fails loud on the first malformed entry, naming the index:

```
APP_PREVIOUS_KEYS entry #2 is malformed: decoded key must be exactly 32 bytes (got 31)
```

> **Better to fail at boot than to silently drop one rotated key and discover later that some payloads can't decrypt.** That's the principle behind the loud-failure stance.

Duplicates are handled in two layers:

- Intra-list duplicates (the same key listed twice in `APP_PREVIOUS_KEYS`) are deduplicated with a `log().warn(...)`.
- A previous-keys entry whose `kid` matches the current `APP_KEY` is dropped with a `log().warn(...)` — the active key doesn't need a previous-keys entry too.

---

## `config/app.ts` — root key and rotation list

The `key` and `previousKeys` fields belong with the rest of your application identity:

```typescript
// config/app.ts
import { env } from 'voltis/config';

export const appConfig = {
    name:        env<string>('APP_NAME', 'My App'),
    environment: env<string>('APP_ENV', 'development'),
    // …other app-level settings…

    // Application root key — every encryption derivation is HKDF'd from this.
    // Mandatory in every environment; boot fails loud if missing or empty.
    key:          env<string>('APP_KEY'),

    // Comma-separated list of rotated-out APP_KEY values. Lets the
    // Encryption module transparently decrypt payloads encrypted under
    // an earlier key via O(1) kid lookup — no trial decryption.
    previousKeys: env<string>('APP_PREVIOUS_KEYS', ''),
};
```

`env<string>('APP_KEY')` is called **without** a call-site fallback because `env.schema.ts` declares `APP_KEY` as required (no `optional: true`, no `default`). The env validator rejects missing or empty values at boot before `config/app.ts` is even evaluated, so a call-site fallback like `env<string>('APP_KEY', '')` would be both unreachable dead code AND misleading — it'd suggest to a reader that an empty string is a live runtime path. The schema is the sole enforcement point for required keys; the call-site stops at naming the variable.

`previousKeys` keeps its call-site `''` because `APP_PREVIOUS_KEYS` is genuinely optional in the schema (`default: ''`); the call-site fallback there mirrors the schema default and isn't misleading.

---

## `config/encryption.ts` — cipher selection and tunables

```typescript
// config/encryption.ts
import { env } from 'voltis/config';
import { EncryptionAlgorithm, type EncryptionConfigShape } from 'voltis/encryption';

export const encryptionConfig: EncryptionConfigShape = {
    // Default cipher for new encryptions. Old payloads keep
    // decrypting under their original algorithm — `default` only
    // affects what `Lockbox.encrypt(...)` produces.
    default: env<EncryptionAlgorithm>('APP_CIPHER', EncryptionAlgorithm.Aes256Gcm),

    drivers: {
        // HMAC algorithm for AES-256-CBC's encrypt-then-MAC step.
        // Embedded per-payload as `mac_alg`, so rotating it only
        // affects new CBC encryptions — old data keeps verifying
        // with its embedded algorithm.
        'aes-256-cbc': {
            hmac: 'sha256',
        },
    },
};
```

### Why only `aes-256-cbc` has a `drivers.*` entry

The three AEAD drivers (`aes-256-gcm`, `aes-128-gcm`, `chacha20-poly1305`) have no v1 tunables. Their 16-byte (128-bit) auth tag is hardcoded to NIST SP 800-38D's recommended setting, and the decrypt path derives the tag length from the payload's actual tag bytes rather than from any config value — so even if a future minor version exposes tag-length tuning, old data keeps decrypting forever.

CBC is the only driver that ships with a tunable in v1: the HMAC algorithm (`sha256` | `sha384` | `sha512`). That choice is embedded in each CBC payload as `mac_alg`, so rotating the config value only affects new encryptions — every old CBC payload keeps verifying with the algorithm it was produced under.

This is the **format-config rotation safety** principle: any config value that affects the ciphertext format is also embedded in every payload it produces, so changing the config value never breaks data encrypted before the change. See [Wire format](./wire-format.md#format-config-rotation-safety).

### `APP_CIPHER` values

The exact strings `EncryptionAlgorithm.*` resolves to:

| Constant | String value | Notes |
|---|---|---|
| `EncryptionAlgorithm.Aes256Gcm` | `"aes-256-gcm"` | Default. Recommended for every new design. |
| `EncryptionAlgorithm.Aes128Gcm` | `"aes-128-gcm"` | Marginally faster where AES-NI is the bottleneck. |
| `EncryptionAlgorithm.ChaCha20Poly1305` | `"chacha20-poly1305"` | AEAD without AES hardware dependency. Pure-JS via `@noble/ciphers`. |
| `EncryptionAlgorithm.Aes256Cbc` | `"aes-256-cbc"` | Legacy. Use only for interop with existing CBC data. |

Pass the typed constant rather than the string literal where you can — same value, but the constant surfaces in IDE autocomplete and reads as intentional API usage.

See [Drivers and algorithms](./drivers.md) for the tradeoffs.

---

## What gets validated at boot

`EncryptionFrameworkModule.register()` runs these checks in order. The first failure throws and aborts boot:

1. **Required `encryption.*` keys present.** `encryption.default`, `encryption.drivers`, `encryption.drivers.aes-256-cbc`. Missing → `EncryptionConfigMissingError(key)`.
2. **Required `app.*` keys present.** `app.key`, `app.previousKeys`. Missing → `EncryptionConfigMissingError(key)`.
3. **`APP_KEY` non-empty.** Empty string or non-string → `EncryptionKeyMissingError`.
4. **`APP_KEY` parses cleanly.** Malformed → `InvalidKeyFormatError(reason)`.
5. **`APP_PREVIOUS_KEYS` parses cleanly.** Per-entry validation; intra-list duplicates warned and dropped; entries matching the current key's kid warned and dropped.
6. **`encryption.default` maps to a registered driver.** Unknown → `EncryptionConfigInvalidError("encryption.default", "<reason>")`.

When boot succeeds, you'll see a single info-level log line:

```
Encryption booted: default=aes-256-gcm, current-kid=8f131fXXXXXXXXXX, previous-keys=0
```

`current-kid` is the first 16 hex chars of `SHA-256(APP_KEY)` — useful when correlating boot logs with payload envelopes during incident response (every encrypted payload carries the kid that produced it).

---

## A complete `.env` example

```bash
# App identity
APP_NAME=My Voltis App
APP_ENV=production

# Encryption — generated once, stored securely, rotated when needed.
APP_KEY=base64:Xh7Y3kS2QmL9pVnJ4Zg5Wd8Tc1Rj6BqEvHsKa0FxOiU=

# Optional rotation list — populated when the active APP_KEY changes.
APP_PREVIOUS_KEYS=

# Default cipher — leave at aes-256-gcm unless you have a reason.
APP_CIPHER=aes-256-gcm
```

For production deployment notes (where this file lives, secret management, key rotation procedure), see [Key rotation](./key-rotation.md) and [Config in production](../deployment/config-and-env-in-production.md).

---

## Related

- [The Lockbox facade](./lockbox.md) — how to use what you've configured.
- [Key rotation](./key-rotation.md) — the operator workflow for rotating `APP_KEY` safely.
- [Wire format](./wire-format.md#format-config-rotation-safety) — the format-config rotation safety guarantees.
- [Config in production](../deployment/config-and-env-in-production.md) — secret management and deployment patterns for env files.

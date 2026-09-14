# Additional Authenticated Data (AAD)

AAD is the encryption module's mechanism for **binding a ciphertext to its surrounding context**. The bytes you pass as `options.aad` are mixed into the auth tag without being included in the ciphertext — so anyone who tampers with the bytes, or replays the ciphertext in a different context, fails authentication.

It's the single capability gap that prevents the most common production attack against application-layer encryption: copying a valid encrypted value out of one user's row, session, or cookie and pasting it into another's.

---

## The mental model

Every `Lockbox.encrypt(value, { aad: ... })` produces an envelope whose auth tag covers:

1. The payload-format version (`v`).
2. The purpose (`null` for default, or whatever `forPurpose(...)` bound).
3. **The bytes you passed as `aad`.**

The framework adds the first two automatically — they're the always-on floor. Your AAD is added on top of that floor, never replacing it. So even callers who never touch `aad` get version-and-purpose binding for free.

On decrypt, the cipher reconstructs the same tag input over `version || purpose || aad` and rejects any mismatch with `TamperedPayloadError`. The cipher doesn't tell you *which* of the three diverged — that would be a discriminating oracle that helps an attacker narrow down what they changed. Debugging legitimate mismatches is the caller's responsibility.

---

## Basic usage

```typescript
import { Lockbox } from 'voltis/encryption';

// Encrypt with AAD
const token = await Lockbox.encrypt(sessionId, { aad: `user:${userId}` });

// Decrypt — same AAD must come back
const recovered = await Lockbox.decrypt(token, { aad: `user:${userId}` });
```

If anything about the AAD differs at decrypt time — including its presence — the call throws `TamperedPayloadError`.

---

## The symmetry rule

This is the only AAD gotcha worth committing to memory: **encrypt and decrypt must see identical AAD bytes**. The cipher enforces it strictly; there is no "best-effort" mode.

| Encrypt | Decrypt | Outcome |
|---|---|---|
| `encrypt(value)` | `decrypt(token)` | ✅ Round-trips. |
| `encrypt(value, { aad: 'user:1' })` | `decrypt(token, { aad: 'user:1' })` | ✅ Round-trips. |
| `encrypt(value, { aad: 'user:1' })` | `decrypt(token)` | ❌ `TamperedPayloadError`. |
| `encrypt(value)` | `decrypt(token, { aad: 'user:1' })` | ❌ `TamperedPayloadError`. |
| `encrypt(value, { aad: 'user:1' })` | `decrypt(token, { aad: 'user:2' })` | ❌ `TamperedPayloadError`. **This is the point of the feature.** |

The error type is identical to a content-tampering failure — cryptographically this is correct (an attacker swapping AAD looks the same as an attacker swapping ciphertext bytes), but it's worth knowing during incident response: a sudden spike in `TamperedPayloadError` on a previously-working endpoint often means the AAD format on one side drifted.

---

## When to use it

AAD is for **binding a ciphertext to its surrounding context** so the ciphertext is worthless out of that context. The canonical patterns:

### Row-bound values you encrypt yourself

```typescript
// Bind the encrypted value to the row it belongs in.
const aad = `row:${tableName}:${rowId}`;

const encryptedNotes = await Lockbox.encrypt(notes, { aad });
const decryptedNotes = await Lockbox.decrypt(encryptedNotes, { aad });
```

Prevents row-swapping attacks — an attacker who can write to the column on row 5 can't copy row 1's `encryptedNotes` value across to escalate, because the AAD won't match when row 5's decrypt path runs.

This is the hand-rolled pattern, and it is the right one whenever the row binding matters. The query builder's built-in [encrypted columns](../database/query-builder/encrypted-columns.md#column-bound-not-row-bound) (`text().encrypted()`) bind by **purpose to the column** — `database.column:<table>.<column>` — and add no per-row AAD: a token moved to another column will not decrypt, but a token copied between rows of the same column will. Where that distinction matters, encrypt the value yourself with this pattern and store the token in an ordinary `text()` column.

### Session tokens

```typescript
const aad = `session:${sessionId}`;

const cookie = await Lockbox.encrypt(JSON.stringify(sessionData), { aad });
```

A leaked cookie can't be replayed as a different session — the session ID is in the AAD, so the cookie bytes only decrypt when paired with the matching session.

### Encrypted files

```typescript
const aad = `file:${filePath}`;

const bytes = await Lockbox.encryptBuffer(fileContents, { aad });
```

Prevents file-swapping in encrypted-at-rest stores. Moving the bytes from `/secrets/api-key` to `/secrets/db-password` invalidates them.

### User-bound payloads

```typescript
const aad = `user:${userId}`;

const verification = await Lockbox.encrypt(emailVerificationCode, { aad });
```

Even if the verification link leaks, it only validates for the user it was issued for.

---

## When **not** to use it

- **Opaque transport encryption with no binding context.** Encrypting an arbitrary string to ship between two trusted services — there's no row, session, or user the bytes are tied to.
- **Values that legitimately move between contexts.** A blob you encrypt once and decrypt under multiple identities can't be AAD-bound to any of them.
- **As a substitute for authentication.** AAD binds a payload to a context, but it doesn't *authenticate* the caller — anyone who learns the AAD format can produce matching decrypts. AAD is defence in depth on top of auth, not a replacement for it.

---

## The stability rule

Once you ship an AAD format for some purpose, that format is **as locked-in as the cipher algorithm itself**.

Changing `aad: \`user:${id}\`` to `aad: \`u:${id}\`` or to JSON-stringified context silently invalidates every previously-encrypted payload — `TamperedPayloadError` for the lot. There is no in-framework rotation mechanism for AAD format changes (and there cannot be one without exposing an authentication oracle).

If you must change format:

- **Option 1 — controlled migration.** Re-encrypt all affected data under the new AAD format. Use `Lockbox.tryDecrypt` so the migration script can branch cleanly on `TamperedPayloadError` for any data that's already been touched.
- **Option 2 — treat as a new purpose.** Ship the new format under a fresh `forPurpose(...)` value. Old payloads stay decryptable under the old purpose; new payloads use the new format under the new purpose. No data touch required. See [Purposes — Pattern 1: parallel-purpose migration](./purposes.md#pattern-1--parallel-purpose-migration-recommended) for the full pattern (it's the same mechanism whether you're rotating AAD format or a purpose name).

Pick option 2 when feasible — it's purely additive and never requires a write sweep.

---

## What you'll see on mismatch

```
TamperedPayloadError: Encrypted payload failed authentication
(cipher: aes-256-gcm). Most commonly a caller-side mismatch —
verify that 'aad' and 'forPurpose' match between the encrypt and
decrypt sites.
```

The message is intentionally narrow:

- **Names the cipher algorithm** — useful for incident-response logging.
- **Points at the most common caller-side causes** (`aad` and `forPurpose` mismatch) — these are user-supplied API options, so naming them is a debugging hint that reveals nothing beyond the public API surface.
- **Does NOT identify WHICH specific tampering caused this failure**. Every authentication-failure path (ciphertext tampered, AAD tampered, IV tampered, version tampered) emits the same bytes — there is no per-attempt discriminating oracle for an attacker to iterate against.

See [`TamperedPayloadError`'s JSDoc](../../src/modules/Encryption/Errors/TamperedPayloadError.ts) for the full cause taxonomy.

The error carries `algorithm` so logs can include which cipher rejected the payload during incident response. The `code` is `"encryption-tampered-payload"` for machine-readable filtering.

```typescript
try {
    await Lockbox.decrypt(token, { aad: 'user:1' });
} catch (error) {
    if (error instanceof TamperedPayloadError) {
        log.warn({
            algorithm: error.algorithm,
            code:      error.code,
        }, 'Decrypt rejected — check AAD and forPurpose symmetry');
    }
    throw error;
}
```

---

## Why no AAD-helper builder API in v1

The framework deliberately ships no `Lockbox.aadForUser(id)` or `Lockbox.aadForRow(table, id)` helpers. Reasons:

- Picking a canonical format on the user's behalf locks it in forever (see the stability rule).
- App-specific helpers are trivially userland code — `function aadForUser(id: number) { return \`user:${id}\`; }`.
- Shipping framework-level format helpers invites the very rotation problem the stability rule warns against.

If a pattern emerges from real userland usage, additive opt-in helpers can land in a future minor version without breaking anything.

---

## Where AAD lives in the wire format

The user-AAD bytes are **not** in the envelope. The cipher binds them into the auth tag, which is in the envelope, but the bytes themselves stay with the caller. That's what makes AAD "additional authenticated data" rather than "additional encrypted data" — it travels alongside the envelope by side channel (your code).

The framework's always-on portion (version + purpose) **is** in the envelope, because it has to be reconstructed by the decrypt path. The full AAD construction is:

```
aadBytes = utf8("v1\x00") || utf8(purpose ?? "") || utf8("\x00") || (userAad ?? empty)
```

See [Wire format](./wire-format.md#aad-construction) for the exact byte layout and why the null separators are mandatory.

The `\x00` byte that separates `purpose` from `userAad` is a structural invariant — purpose strings containing `\x00` are rejected with `InvalidPurposeError` at the `forPurpose(...)` call site (and as a backstop, inside `buildAad`). Without this guard, an attacker controlling either field could shift bytes across the boundary and produce byte-equal AAD for distinct semantic inputs. `userAad` has no such restriction — it's the final segment and may contain any bytes (including `\x00`) because there's nothing after it for boundary ambiguity. See [Purposes — picking purpose names](./purposes.md#picking-purpose-names) for the userland-facing rule.

---

## Related

- [The Lockbox facade](./lockbox.md) — every method that accepts `options.aad`.
- [Signing](./signing.md) — `sign` / `verify` accept the same `options.aad`, bound into the MAC.
- [Purposes](./purposes.md) — `forPurpose(...)` is a different binding mechanism (key derivation), often combined with AAD.
- [Errors](./errors.md#tamperedpayloaderror) — `TamperedPayloadError` details.
- [Wire format](./wire-format.md#aad-construction) — exact AAD byte layout.

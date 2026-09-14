# Key rotation

Voltis is designed for **transparent key rotation**. When you swap the active `APP_KEY`, payloads encrypted under the old key keep decrypting — without trial decrypts, without per-payload migration, and without an outage.

The mechanism is the **`kid`** (key fingerprint) embedded in every encrypted payload. On decrypt, the manager reads the kid, finds the matching root key in `APP_KEY + APP_PREVIOUS_KEYS` in a single `Map` lookup, and uses it to derive the per-purpose key needed for the cipher. No trial-and-error, no O(N) scan across previous keys.

---

## The rotation workflow

Rotating `APP_KEY` is a four-step operator procedure:

### 1. Generate the new key

```bash
bun -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"
# → base64:Yz9R2nB7Ms4tWk6dF8Pq1Ja3Xv0Eu5Hc...
```

### 2. Move the current `APP_KEY` into `APP_PREVIOUS_KEYS`

In your `.env` (or your secrets store, in production):

```bash
# Before
APP_KEY=base64:OldKeyAAAAA...=
APP_PREVIOUS_KEYS=

# After
APP_KEY=base64:NewKeyBBBBB...=
APP_PREVIOUS_KEYS=base64:OldKeyAAAAA...=
```

### 3. Restart the app

`EncryptionFrameworkModule.register()` re-runs and the new `APP_KEY` becomes the producing key for all new encryptions. Old payloads continue decrypting via the embedded kid lookup against `APP_PREVIOUS_KEYS`.

### 4. (Optional) Re-encryption sweep, then drop the old key

Once every payload that was encrypted under the old key has been re-encrypted under the new key — either through normal write paths or a deliberate sweep (see below) — you can remove the old key from `APP_PREVIOUS_KEYS`. **Don't drop a key from `APP_PREVIOUS_KEYS` while data still references it** — the next decrypt attempt will throw `KeyNotFoundError`.

If you're not sure, leave it there. There's no security cost to keeping retired keys in `APP_PREVIOUS_KEYS` (they're idle unless something asks for them), and the lookup is O(1) regardless of list length.

---

## What does NOT rotate automatically

Rotating `APP_KEY` does **not** re-encrypt existing data. Old payloads stay encrypted under the old key and the old payload's `kid` field tells the manager which key to use on decrypt.

If your threat model requires that all data be encrypted under the *active* key (e.g. you suspect the old key was compromised), you need a deliberate re-encryption sweep. See below.

---

## Re-encryption sweeps

The diagnostic helper for this workflow is `Lockbox.usesCurrentKey(token)`:

```typescript
import { Lockbox } from 'voltis/encryption';

// In a background job iterating encrypted DB columns
for await (const row of rowsWithEncryptedColumn()) {
    if (Lockbox.usesCurrentKey(row.encryptedNotes)) {
        continue; // Already on the current key
    }

    const plaintext = await Lockbox.decrypt(row.encryptedNotes, {
        aad: `row:notes:${row.id}`,
    });

    row.encryptedNotes = await Lockbox.encrypt(plaintext, {
        aad: `row:notes:${row.id}`,
    });

    await row.save();
}
```

`usesCurrentKey` returns `true` when the payload's `kid` matches the current `APP_KEY`'s kid, `false` otherwise. It defensively returns `false` for unparseable tokens too — re-encrypting on unknown input is safer than silently skipping.

When the sweep finishes, every payload in that column references the current key, and the old key can be safely removed from `APP_PREVIOUS_KEYS`.

### Inspecting before re-encrypting

If your sweep needs more context (which purpose is this? which algorithm?) before deciding how to re-encrypt, `Lockbox.inspect(token)` reads the metadata without decrypting:

```typescript
const inspectResult = Lockbox.inspect(row.encryptedNotes);
if (!inspectResult.ok) {
    // Probably not a Lockbox payload at all — InvalidPayloadError
    log.warn({ rowId: row.id }, 'Unparseable payload in encrypted column');
    continue;
}

const { usedKid, usedAlgorithm, wasRotated, purpose, payloadVersion } = inspectResult.value;
// branch on whichever combination matters
```

See [The Lockbox facade — `inspect`](./lockbox.md#lockboxinspecttoken) for the full shape.

---

## Recovering from `KeyNotFoundError`

`KeyNotFoundError` means the payload's `kid` matches neither the current `APP_KEY` nor any `APP_PREVIOUS_KEYS` entry. The data was encrypted under a key this runtime does not have access to.

The error message includes the kid for diagnostics:

```
KeyNotFoundError: No known encryption key matches the kid '8f131f0a2c5e7d91' embedded in this payload.
The data was encrypted under a key not present in APP_KEY or APP_PREVIOUS_KEYS. If this is data you
expect to decrypt, add the producing key to APP_PREVIOUS_KEYS and restart.
```

Recovery paths, in priority order:

1. **Find the producing key.** If you have it (in a backup, a secrets store, a git history of `.env.production` you really shouldn't have but might) — add it to `APP_PREVIOUS_KEYS` and restart. The kid in the error message tells you which key to look for: `KeyFingerprint.compute` is `Hasher.sha256(decodedKey).slice(0, 16)`, so you can verify a candidate key matches the kid by running that locally.

2. **Discard the data.** If the payload represents something the user can re-create (a session, a verification link, a magic-link login), force a re-issue rather than crashing the request. `Lockbox.tryDecrypt` gives you a clean `Result.error` branch for this:

    ```typescript
    const result = await Lockbox.tryDecrypt(token);
    if (!result.ok && result.error instanceof KeyNotFoundError) {
        return { reissueRequired: true };
    }
    ```

3. **Accept the loss.** If the data was encrypted-at-rest with no source of truth elsewhere and the producing key is genuinely gone, the data is gone. This is what happens when secrets get rotated without an `APP_PREVIOUS_KEYS` entry first — the loud-failure stance at boot exists specifically to surface "you forgot to migrate the old key" early. Once it's hit at runtime, the data is unrecoverable.

---

## What rotation affects across the framework

| Concern | Effect of rotating `APP_KEY` |
|---|---|
| `Lockbox.encrypt(...)` | Produces payloads with the new `kid`. |
| `Lockbox.decrypt(...)` on old payloads | Still works — kid lookup finds the old key in `APP_PREVIOUS_KEYS`. |
| Every `forPurpose(...)` derived key | Re-derives from the new `APP_KEY`. Cryptographically independent of the old derived keys. |
| Embedded `purpose` semantics | Unchanged — purpose strings have the same meaning under any `APP_KEY`. |
| AAD format | Unchanged — AAD is bound at the per-payload auth tag, not at the key. |
| Existing payloads' auth tags | Unchanged — old payloads still verify under the old derived keys. |
| Encrypted database columns (`database.column:…` purposes) | Reads keep working while the producing key is in `APP_PREVIOUS_KEYS`; new writes seal under the new key. A re-encryption sweep — read each row, write it back — moves stored tokens to the current key, and `Lockbox.usesCurrentKey(token)` tells you which rows still need it. See [Encrypted columns — key rotation](../database/query-builder/encrypted-columns.md#key-rotation). |
| Keyset pagination cursors (`database.pagination-cursor`) | Cursors already issued keep working while the producing key is listed; a rotation that drops the previous key invalidates every cursor a client still holds — `InvalidCursorError` from the options form of `paginate()`, a `400` `InvalidCursorException` from its request form — and the client starts from the first page again. See [Pagination — cursors](../database/query-builder/pagination.md#cursors) and [Pagination — In production](../pagination/configuration.md#in-production). |

---

## Why kid-based lookup, not trial decryption

Some frameworks handle rotation by trial-decrypting against every previous key until one works. That has two costs:

- **O(N) decrypts per payload** when the active key isn't the producing key. For a long-lived app that's been through several rotations, this adds up.
- **No way to tell legitimate "wrong key" from active tampering.** Every previous key attempt produces a tag-verification failure; only the last one's outcome matters. Logging and alerting are noisy.

Voltis embeds a `kid` in every payload so lookup is O(1): one `Map.get` produces either the matching root key or `KeyNotFoundError`. Auth-tag failure can then be unambiguously attributed to tampering or AAD mismatch, not to "we tried the wrong key first."

The kid is 16 hex characters (64 bits) of `SHA-256(APP_KEY)`. Collision probability between any two distinct keys is ~2⁻⁶⁴ — mathematically negligible in practice. Even if a collision somehow occurred, the auth tag would still catch a wrong-key decrypt (a kid match is a *lookup hint*, not authentication).

See [Wire format — kid](./wire-format.md#kid--key-fingerprint) for the format spec.

---

## Rotation checklist

When rotating `APP_KEY` in production:

1. [ ] Generate the new `base64:` key with proper entropy (`require('crypto').randomBytes(32)` or equivalent).
2. [ ] Update your secrets store: set `APP_KEY` to the new value, append the previous value to `APP_PREVIOUS_KEYS`.
3. [ ] Roll your app processes one at a time. Workers and HTTP nodes both need to be on the same `APP_KEY + APP_PREVIOUS_KEYS` set to avoid an inter-node decrypt asymmetry during the rollover.
4. [ ] Verify with a known-good payload from before the rotation that decrypt still works (`Lockbox.inspect(token)` to read the kid, then `Lockbox.decrypt(token)` to confirm).
5. [ ] (Optional, and only when your threat model requires it) Run a re-encryption sweep across long-lived encrypted data — DB columns, files, etc.
6. [ ] (Optional, and only when no data still references the old key) Remove the old key from `APP_PREVIOUS_KEYS` and restart.

Skipping step 2 (forgetting to add the old key to `APP_PREVIOUS_KEYS`) is the most common operator mistake. The first decrypt of an old payload after the restart will throw `KeyNotFoundError` and there's no graceful recovery short of re-adding the key. Always migrate first, rotate second.

---

## Related

- [Configuration](./configuration.md) — `APP_KEY` and `APP_PREVIOUS_KEYS` env vars and config.
- [The Lockbox facade — `usesCurrentKey`](./lockbox.md#lockboxusescurrentkeytoken) — the rotation sweep helper.
- [Signing](./signing.md) — signed tokens embed the same `kid` and survive rotation identically; a rotated-out key surfaces as `KeyNotFoundError`.
- [The Lockbox facade — `inspect`](./lockbox.md#lockboxinspecttoken) — read kid / algorithm / purpose without decrypting.
- [Errors — `KeyNotFoundError`](./errors.md#keynotfounderror) — recovery patterns when a kid no longer matches.
- [Wire format — kid](./wire-format.md#kid--key-fingerprint) — how the kid is computed and embedded.

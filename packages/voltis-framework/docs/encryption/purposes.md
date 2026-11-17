# Per-purpose keys (`forPurpose(...)`)

`forPurpose(...)` is the encryption module's mechanism for **derived-key isolation**. Every purpose value gets its own HKDF-derived key from the root `APP_KEY` — payloads encrypted under one purpose cannot be decrypted under another, even though the same `APP_KEY` produced both.

It's the right tool when you want different *kinds* of encrypted data (invoice links, file-download links, encrypted DB columns) to be **cryptographically independent** so that compromise or analysis of one kind tells an attacker nothing about another.

---

## The mental model

The `APP_KEY` you set in `.env` is never used directly as a cipher key. On every encrypt, the manager runs **HKDF-SHA-256** over the parsed `APP_KEY` with a purpose-specific `info` string to derive the actual key the cipher sees.

The HKDF `info` string namespace:

| Selector | `info` string passed to HKDF |
|---|---|
| Default (no purpose) | `"voltis.encryption:default"` |
| `forPurpose("X")` | `"voltis.encryption:purpose:X"` |

The `purpose:` infix on user-provided values means a user calling `forPurpose("default")` does **not** collide with the default-purpose derivation — they get a key derived from `"voltis.encryption:purpose:default"`, distinct from the framework's `"voltis.encryption:default"`.

> **Signing uses a parallel namespace.** `Lockbox.sign` (the signing surface) derives through the same machinery but under a distinct `"voltis.signing:*"` namespace, so a signing key and an encryption key are independent even under the same purpose. See [Signing → key separation](./signing.md#signing-keys-are-separate-from-encryption-keys).

HKDF is deterministic — same `APP_KEY` + same `info` always produces the same bytes — so a derived key is repeatable across processes without any coordination.

---

## Basic usage

```typescript
// Illustrative — assumes invoiceId and bankDetails, strings of your own
import { Lockbox } from 'voltis/encryption';

// Each purpose gets its own derived key
const invoiceToken       = await Lockbox.forPurpose('invoice-link').encrypt(invoiceId);
const recoveredInvoiceId = await Lockbox.forPurpose('invoice-link').decrypt(invoiceToken);

const storedBankDetails  = await Lockbox.forPurpose('bank-details').encrypt(bankDetails);
const recoveredDetails   = await Lockbox.forPurpose('bank-details').decrypt(storedBankDetails);
```

The two derived keys (`invoice-link` and `bank-details`) are cryptographically independent. A leaked invoice link tells an attacker nothing about the bytes of any stored bank details under the same `APP_KEY`.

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
// Illustrative — assumes token, an encrypted payload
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
// Illustrative — assumes value, the plaintext to encrypt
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
| What it isolates | A *kind* of data (invoice link, file-download link, encrypted column) | A *specific instance* of a kind (user 5's bank details, row 42's column) |
| Mechanism | Different HKDF-derived key per purpose | Bytes mixed into the cipher's auth tag |
| Granularity | One key per purpose string | One auth-tag binding per encrypted payload |
| What changes if the value differs | Different derived key — entirely separate ciphertext space | Same key, different tag computation |
| Typical lifecycle | Set once per system design, rarely changes | Recomputed per encrypt/decrypt from per-instance context |
| Carried in the envelope | Yes — `purpose` field | No — caller passes it back at decrypt time |

**Use both together** when you have both a kind and an instance:

```typescript
// Kind: "bank-details". Instance: this user.
const storedBankDetails = await Lockbox
    .forPurpose('bank-details')
    .encrypt(bankDetails, { aad: `user:${userId}` });

// Decrypt — both must match.
const recovered = await Lockbox
    .forPurpose('bank-details')
    .decrypt(storedBankDetails, { aad: `user:${userId}` });
```

The stored value now requires both:
- The right derived key (only `forPurpose('bank-details')` matches), and
- The right user-AAD (only the matching `user:N` matches).

A value copied out of one row can't be read under a different purpose (wrong key) nor as another user's (wrong AAD).

---

## Picking purpose names

A purpose name is a stable string identifier you pick once and live with. There are no hard rules, but a few conventions that age well:

- **Hyphenate to namespace.** `invoice-link`, `file-download-link`, `webhook-signature`. Reads cleanly and stays grep-able.
- **Match the lifecycle**, not the cipher choice. `invoice-link` (lifecycle), not `aes-256-gcm` (cipher). The cipher is `driver(...)` territory; the purpose names *what the encryption is for*.
- **Keep them short and lowercase.** They end up in every payload envelope; bloating the string costs bytes per payload at scale.
- **Don't put PII or secrets in the purpose.** The purpose ends up in the (unencrypted) envelope `purpose` field. `user-${id}` is a smell — use AAD for that.
- **No null bytes (`\x00`).** Purpose strings containing `\x00` are rejected with `InvalidPurposeError` at the `forPurpose(...)` call site. The null byte is the AAD separator the framework uses to split purpose from user-AAD bytes; allowing it inside a purpose would let a caller (intentionally or accidentally) shift bytes across the boundary and produce byte-equal AAD for distinct (purpose, userAad) pairs. In practice this rule never bites real code — purpose names are developer-chosen constants like `"invoice-link"`, never assembled from runtime input. See [AAD — the structural invariant](./aad.md#where-aad-lives-in-the-wire-format).

Treat purpose strings as carefully as you treat config keys — once a purpose ships to production, renaming it is a real migration. See [Renaming or rotating a purpose](#renaming-or-rotating-a-purpose) for the pattern.

### Framework-minted purposes

Two framework features mint purposes of their own, through the same `forPurpose(...)` machinery — so they are cryptographically independent of every purpose you pick, and of each other:

- **Encrypted database columns** derive `database.column:<table>.<column>` — or `database.column:<schema>.<table>.<column>` for a table declared under a schema — from the declaration, unless the column pins an explicit `purpose`. A `.` or `\` inside a name is escaped (`\.` and `\\`), so a table literally named `tenant.users` and the table `users` under the schema `tenant` never share a purpose. The derived name lands in every stored token's envelope like any other purpose, and `Lockbox.forPurpose('database.column:users.journal')` reads what the builder wrote. See [Encrypted columns](../database/query-builder/encrypted-columns.md#the-purpose-contract).
- **Keyset pagination cursors** are protected under `database.pagination-cursor`, with the query's fingerprint as AAD. See [Pagination — cursors](../database/query-builder/pagination.md#cursors).

Neither name is reserved from you — a userland `forPurpose('database.column:…')` derives the same key, which is exactly what makes the interop above work — but pick your own names outside the `database.` prefix so intent stays legible.

---

## Renaming or rotating a purpose

Once you ship a purpose to production, **the name is as locked-in as the cipher algorithm itself**.

Changing `Lockbox.forPurpose('invoice-url')` to `Lockbox.forPurpose('invoice-link')` produces a different HKDF-derived key for every new encryption. Old payloads — which carry `purpose: "invoice-url"` in their envelope — become undecryptable under the new name (`TamperedPayloadError` because the purpose-symmetry check fails, before any cipher work).

There is **no in-framework alias mechanism** for purpose-name changes. There can't be one without weakening the symmetry guarantee that makes `forPurpose` a real isolation primitive: any "try the new name, fall back to the old name" path would let an attacker who controls the envelope's purpose field shift bytes between purpose spaces.

If you must change a purpose name, you have two patterns — both work, but they're for different situations.

The same rule reaches encrypted database columns from the other direction: a column that never pinned a `purpose` derives it from its table and column names, so **renaming the column, the table or its schema is a purpose rename** — every stored token stops decrypting, surfacing as [`ColumnDecryptionError`](../database/errors.md#columndecryptionerror) on the first read. Pin `purpose` to the old derived name *before* the rename, or migrate with the patterns below. See [Encrypted columns — renaming is a purpose change](../database/query-builder/encrypted-columns.md#renaming-is-a-purpose-change).

### Pattern 1 — Parallel-purpose migration (recommended)

Ship the new name as a **separate, additive purpose**. Old code paths continue reading and writing under the old name; new code paths read and write under the new name. Both purposes coexist indefinitely, with no data touch required:

```typescript
// Old code (still works, still ships)
const oldToken = await Lockbox.forPurpose('invoice-url').encrypt(invoiceId);
const invoiceIdBack = await Lockbox.forPurpose('invoice-url').decrypt(oldToken);

// New code, post-rename
const newToken = await Lockbox.forPurpose('invoice-link').encrypt(invoiceId);
const invoiceIdBack2 = await Lockbox.forPurpose('invoice-link').decrypt(newToken);
```

The decrypt path branches on which purpose produced the token. For unknown tokens, `Lockbox.inspect(token)` reads the purpose without decrypting:

```typescript
const inspectResult = Lockbox.inspect(token);
if (!inspectResult.ok) {
    throw inspectResult.error;
}

const purpose = inspectResult.value.purpose;

const value = purpose === 'invoice-link'
    ? await Lockbox.forPurpose('invoice-link').decrypt(token)
    : await Lockbox.forPurpose('invoice-url').decrypt(token);
```

When this pattern works well:
- The data has a natural expiry (invoice links expire in a week, file-download links in an hour). Just keep reading under both purposes until the last old payload has rolled off; then delete the old read path.
- The data lives in a place you can write to incrementally (request handlers re-issuing tokens, normal write paths producing new payloads), and you don't need every payload to be on the new name *immediately*.

When to escalate to Pattern 2:
- The data is long-lived and never naturally expires (encrypted DB columns, encrypted files, audit logs you keep forever) — the old purpose stays in production indefinitely if you don't migrate.
- Compliance or security requires that nothing in production reference the old name after the rename completes.

### Pattern 2 — Controlled re-encryption sweep

Decrypt every payload under the old purpose, re-encrypt it under the new purpose, write it back. Then delete the old read path entirely.

A sweep belongs in a console command, whose `handle()` runs in a request scope of its own. The command below moves a `notes` table shaped like the one on [Key rotation — Re-encryption sweeps](./key-rotation.md#re-encryption-sweeps), but whose tokens were sealed under a `note` purpose, to `note-body`, walking it through its table repository a batch at a time and committing each batch:

```typescript
// modules/Notes/Interface/Commands/MoveNotePurposeCommand.ts
import { defineSignature } from 'voltis/console';
import { Lockbox, TamperedPayloadError } from 'voltis/encryption';

import { NoteRepository } from '@modules/Notes/Infrastructure/Persistence/NoteRepository';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

export class MoveNotePurposeCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('notes:move-purpose');

    public static readonly description = "Re-encrypt every note from the 'note' purpose to 'note-body'.";

    public constructor(private readonly notes: NoteRepository)
    {
        super();
    }

    public async handle(): Promise<number>
    {
        await this.notes.query().chunk(500, async (batch) =>
        {
            for (const note of batch)
            {
                const oldPurposeResult = await Lockbox
                    .forPurpose('note')
                    .tryDecrypt(note.encryptedBody, { aad: `row:notes:${note.id}` });

                if (oldPurposeResult.ok === false)
                {
                    if (oldPurposeResult.error instanceof TamperedPayloadError)
                    {
                        // Almost certainly already moved to the new purpose.
                        continue;
                    }

                    throw oldPurposeResult.error; // KeyNotFoundError, etc.
                }

                note.encryptedBody = await Lockbox
                    .forPurpose('note-body')
                    .encrypt(oldPurposeResult.value, { aad: `row:notes:${note.id}` });

                this.notes.stage(note);
            }

            await this.commit(); // writes this batch's moved notes
        });

        return this.succeed("Every note is under the 'note-body' purpose.");
    }
}
```

The `tryDecrypt` + `TamperedPayloadError`-skip dance is the safety net: running the sweep twice (or against partially-migrated data) is idempotent, because already-migrated rows fail the old-purpose decrypt cleanly and get skipped. Each batch's `commit()` writes the rows it staged, so a sweep that stops part-way keeps the batches it committed; a throw inside the callback ends the walk, and that batch's staged rows are never committed by the sweep. A query-builder `update()` is the alternative when the table has no repository, as on [Key rotation](./key-rotation.md#re-encryption-sweeps).

Use Pattern 2 when:
- Pattern 1 isn't acceptable (data never expires, compliance demands a clean cutover).
- You can run a sweep command over the affected dataset without blocking production.
- You're prepared to handle partial-sweep failure modes (network blip mid-sweep, process restart) — the `TamperedPayloadError`-skip path makes the sweep restartable, but if your dataset is large enough that "restart from the top" is unacceptable, you'll want resumable cursoring.

### Why the framework can't do this for you

This is the same constraint as [AAD format changes](./aad.md#the-stability-rule): any "automatic fallback" mechanism the framework could ship would have to attempt decrypt under multiple purposes and tell the caller which one verified. That's an authentication oracle by definition — exactly what AEAD is built to prevent.

The two patterns above are the only safe answers. Pick Pattern 1 when the data lifecycle lets you, Pattern 2 when it doesn't.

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
- [Signing](./signing.md) — `forPurpose(...)` derives an independent signing key, exactly as it does for encryption.
- [AAD](./aad.md) — instance-level binding, often combined with purposes.
- [Key rotation](./key-rotation.md) — how purposes interact with `APP_KEY` rotation.
- [Wire format](./wire-format.md) — how `purpose` appears in the envelope and what gets bound into the auth tag.
- [Encrypted columns](../database/query-builder/encrypted-columns.md) — the database module's purpose-minting consumer: the derived `database.column:…` names, the rename hazard, and reading the tokens yourself.
- [ORM — Working at scale](../database/orm/working-at-scale.md) — a repository's `chunk()`, the walk the Pattern 2 command uses.

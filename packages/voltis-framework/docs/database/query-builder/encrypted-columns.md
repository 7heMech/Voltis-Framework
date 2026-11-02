# Encrypted columns

A column declared `.encrypted()` is encrypted at rest without your code ever touching a cipher: the builder encrypts a value through the Encryption module just before the statement leaves the process, and decrypts each cell as rows are assembled. The database only ever holds a token, so the column can do exactly what ciphertext honestly supports — be stored, be read back, be tested for null, be counted — and refuses everything that would compare, order or compute over it. Every token is sealed under a purpose bound to its column, which is what makes the tokens interchangeable with the `Lockbox` facade and non-interchangeable between columns.

---

## Declaring

`.encrypted()` is a member of the text family (`text()`, `varchar()`, `citext()`, `uuid()`) and of the JSON family (`jsonb<Shape>()`, `json<Shape>()`). It takes an optional `EncryptedColumnOptions` — `{ purpose?: string }` — and chains in any order with the shared modifiers, so a nullable encrypted column reads `text().encrypted().nullable()` or `text().nullable().encrypted()`:

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/JournalsTable.ts
import { foreignId, idPrimaryKey, jsonb, table, text } from 'voltis/database';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

type Mood = {
    score: number;
    tags: string[];
};

export const journals = table('journals', {
    id: idPrimaryKey(),
    userId: foreignId(() => users.id).unique(),
    entry: text().encrypted(),
    mood: jsonb<Mood>().encrypted({ purpose: 'journals.mood' }).nullable(),
});
```

What the declaration means:

- **The cell type stays the plaintext's.** `journals.$row` is `{ id: number; userId: number; entry: string; mood: Mood | null }` — an encrypted column is invisible in the row shapes, on the way in and on the way out.
- **The stored column is `text`.** Whatever the plaintext's shape, the table column holds the Encryption module's token — declare it as `text` in the database, nullable when the column is nullable.
- **A JSON column is one token, not a document.** The document is serialised with `JSON.stringify` before encryption and parsed back with `PrototypeSafeJson.parse(text, { dangerousKeys: 'strip' })` after decryption, so a planted `__proto__` key is stripped rather than making the row unreadable. The server never sees the fields, so no JSON operator applies — see [What is refused, and why](#what-is-refused-and-why).
- **Encryption happens at the execution boundary.** The compiled statement carries the plaintext bind; the execution boundary replaces it with a token before the driver sees the statement, and the row assembler decrypts every projected cell whose column is encrypted. `null` is bound as SQL `NULL` and read back as `null` — there is nothing to encrypt, and a token would not be null.
- **The purpose is derived unless you pin it.** `entry` above is sealed under `database.column:journals.entry`; `mood` under the explicit `journals.mood`. The full rule is under [The purpose contract](#the-purpose-contract).

An encrypted declaration has no `array()`, and the array family has no `encrypted()` — neither exists to call. What it refuses to carry (a default, a primary key, a reference, a unique constraint, an index, a generation expression, a `oneOf()` refinement, a collation, a `varchar` length, an empty purpose) is listed with its messages below.

---

## What you can do

Everything on this list goes through the builder, which is the only path that encrypts and decrypts:

- **Select it.** `select(journals.entry)`, the default projection, `returning(journals.entry)`, `value(journals.entry)`, `pluck(journals.entry)`, a `stream()` and a `chunk()` walk all hand back the plaintext — the cell is decrypted wherever it lands, at its own path in a row nested by a join too.
- **Write a plain value.** `values({ entry: '…' })` and `set({ entry: '…' })` take the plaintext; the boundary encrypts it. An assignment of `null` binds SQL `NULL`. A text column takes a `string`, a JSON column a serialisable document — a value of another kind is refused at the call: `the encrypted column 'entry' of 'journals' takes a string — received number`, or `takes a JSON-serialisable document — received function` for a JSON column handed a function, symbol or bigint.
- **Copy it in an upsert arm.** `excluded()` of an encrypted column sealed under the same purpose — in practice the column itself — is the one expression an encrypted column accepts, the token the insert itself bound, so `doUpdate({ set: { entry: excluded(journals.entry) } })` and `doUpdateFromExcluded()` both work ([Upserts and merge](./upserts-and-merge.md#insert--on-conflict)).
- **Test for null.** `isNull()` and `isNotNull()` remain: a token's presence says nothing about its plaintext.
- **Count it.** `count()` over the query and `count(journals.entry)` — which counts the non-null cells — are the aggregates ciphertext answers honestly.
- **Rename it in the output.** `journals.entry.as('note')` names the decrypted cell.

```typescript
// Illustrative — assumes the journals table from Declaring
import { count, db, excluded } from 'voltis/database';

const entryId = await db().insert(journals)
    .values({ userId: 1, entry: 'a private note', mood: { score: 4, tags: ['calm'] } })
    .returning(journals.id)
    .value();

const written = await db().from(journals).where(journals.id.eq(entryId)).firstOrFail();
// → { id: 1, userId: 1, entry: 'a private note', mood: { score: 4, tags: ['calm'] } }

const withMood = await db().from(journals)
    .select(journals.id, journals.entry.as('note'))
    .where(journals.mood.isNotNull())
    .get();
// → [{ id: 1, note: 'a private note' }]

const total = await db().from(journals).select(count(journals.entry).as('entries')).first();
// → { entries: 1 }

await db().update(journals).set({ entry: 'rewritten' }).where(journals.id.eq(entryId)).execute();

await db().insert(journals)
    .values({ userId: 1, entry: 'upserted' })
    .onConflict(journals.userId)
    .doUpdate({ set: { entry: excluded(journals.entry) } })
    .execute();
```

Reads and writes inside a `transaction()` and rows pulled through a `stream()` decrypt the same way — every path that assembles rows runs the same cipher.

---

## What is refused, and why

Ciphertext is randomised per write: two equal plaintexts are two different tokens, a token orders as nothing, and a plaintext bound beside a token would cross the wire in the clear. So anything that would compare, order, group, de-duplicate or compute over the column is refused **at the call**, before any SQL exists — a `QueryBuildError` naming the column and the reason. Several are compile errors first: the comparison members take `never`, so any argument fails to type-check; a comparand or an `in()` subquery refuses an expression carrying the ciphertext mark; and a value derived from the column types to `never`. Every refusal throws as well, so a call past the types meets the same wall — and `asc()` / `desc()` and the declaration-time modifiers, which only throw, return `never`, so nothing can be chained after them. Every `QueryBuildError` message begins `The query cannot be built:` and every `SchemaDefinitionError` message `Invalid schema definition:`; the text quoted below is what follows.

### At declaration — `SchemaDefinitionError`

- **A default**, given before or after `.encrypted()`: `an encrypted column cannot carry a default — the database would store that plaintext in the clear for every row that omits the column`.
- **A primary key**: `an encrypted column cannot carry a primary key — ciphertext is random per write and identifies nothing`.
- **A reference**: `an encrypted column cannot carry a reference — ciphertext is random per write and matches nothing`.
- **A unique constraint**: `an encrypted column cannot carry a unique constraint — ciphertext is random per write, so equal plaintexts never collide and the constraint constrains nothing`.
- **An index**: `an encrypted column cannot carry an index — ciphertext is random per write, so an index over it serves no lookup`.
- **A generation expression**: `an encrypted column cannot carry a generation expression — the database would compute and store its value in the clear`.
- **`oneOf([...])` then `.encrypted()`**: `oneOf() and encrypted() cannot combine — a check constraint over ciphertext checks nothing`.
- **`collate()` then `.encrypted()`**: `collate() and encrypted() cannot combine — ciphertext is random per write, so a collation over it orders nothing`.
- **`varchar(n)` then `.encrypted()`**: `varchar(255) and encrypted() cannot combine — the stored column is text holding a token longer than any plaintext; declare text().encrypted() instead`.
- **The column in a table-level declaration** — `index()` and its `include()`, `unique()` and `foreignKey()`, each named in its own message: `index() cannot include the encrypted column 'entry' — ciphertext is random per write, so an index over it serves no lookup`; `unique() cannot include the encrypted column 'entry' — ciphertext is random per write, so a unique constraint over it constrains nothing`; `foreignKey() cannot include the encrypted column 'entry' — ciphertext is random per write, so a foreign key over it matches nothing`.
- **An empty purpose, or one holding NUL**: `encrypted({ purpose }) needs a non-empty purpose without NUL characters`.
- **A values list declaring one** is refused by `valuesSource()` itself — a values list binds its rows as written — with a `QueryBuildError`; the message is on [Declaring tables — typed values lists](../schema/declaring-tables.md#typed-values-lists).

The default, key, reference, unique constraint, index and generation refusals hold in either chain order — the modifier before `.encrypted()` or after it. `oneOf()` and `collate()` are refused before it; after it, neither they nor `array()` exist on the declaration, and an array has no `encrypted()` of its own.

### In a query — `QueryBuildError`

- **Comparison by value** — `eq()`, `ne()`, `in()`, `notIn()`, `isDistinctFrom()`, `isNotDistinctFrom()`: `the encrypted column 'entry' of 'journals' cannot be compared by value — the database holds only ciphertext, so the comparison would match nothing and the plaintext would cross the wire in the clear; read the rows and compare in the application, or keep a searchable column beside it`.
- **As the other side of a comparison or computation** — `journals.userId.eq(journals.entry)`, or any operand position: `the encrypted column 'entry' of 'journals' cannot be an operand — the database holds only its ciphertext, so the comparison or computation would work on the token; read the rows and compare in the application, or keep a searchable column beside it`.
- **Ordering** — `asc()` / `desc()`: `the encrypted column 'entry' of 'journals' cannot order rows — ciphertext has no meaningful order; order by another column`. A keyset walk cannot key on it either — [Chunking](./chunking.md#what-every-keyset-walk-requires).
- **The same calls on anything carrying the value** — `excluded(journals.entry)` inside a `do update` arm's `where`, and `single()` of a select over the column, refuse comparison and ordering in the same words, naming the carrier: `excluded() of the encrypted column 'entry' cannot be compared by value — …`, `a single-column query selecting an encrypted column cannot be compared by value — …`. The refusal follows the family, not the helper — `excluded()` of a plaintext column keeps every operator — so a plaintext comparand never crosses the wire beside a token it could not equal; `isNull()` / `isNotNull()` and `as()` remain on both.
- **A derived expression** — `coalesce()`, `nullif()`, `greatest()`, `least()`, `caseWhen()` and its `when()` / `else()`, `stringAgg()`, `tsRank()`, `tsRankCd()`, `tsHeadline()`, in any argument position: `coalesce() cannot take the encrypted column 'entry' of 'journals' — the database holds only its ciphertext, so the expression would compute on the token, and a plaintext bound beside it would cross the wire in the clear; read the rows and compute in the application`. The text and JSON operators — patterns, `concat()`, `lower()`, `field()`, `path()` and the rest — are not on the column at all.
- **A cast, either way** — `cast(journals.entry, …)`: `cast() cannot cast an encrypted column — the database holds only its ciphertext`; and a cast *to* an encrypted declaration: `cast() cannot cast to an encrypted declaration — encryption happens at the execution boundary, never in the database`.
- **Every aggregate but `count()`** — `sum()`, `avg()`, `min()`, `max()`, `boolAnd()`, `boolOr()`, `arrayAgg()`, `jsonbAgg()`, named by the SQL function: `sum() cannot aggregate an encrypted column — the database holds only its ciphertext; read the rows and aggregate in the application`. `stringAgg()` is caught by the derived-expression refusal above.
- **`distinct()` on an aggregate** — `countDistinct(journals.entry)` or `count(journals.entry).distinct()`: `distinct() cannot de-duplicate an encrypted column's cells — ciphertext is randomised per encryption, so every token is distinct and count(distinct …) would be the row count; count the distinct plaintexts in the application`.
- **A window function over it** — `lag()`, `lead()`, `firstValue()`, `lastValue()`, named by the SQL function: `lag() cannot window over an encrypted column — the database holds only its ciphertext`.
- **A window partitioned by it** — `over({ partitionBy: [journals.entry] })` or a named `window()`: `a window cannot partition by the encrypted column 'entry' of 'journals' — ciphertext is randomised per encryption, so every row would form its own partition; partition by another column`.
- **`in()` / `notIn()` against a subquery selecting it** — `journals.userId.in(db().from(journals).select(journals.entry).single())`: `in() cannot match against a subquery that selects an encrypted column — the database holds only its ciphertext, so no plaintext would ever match; read the rows and compare in the application`.
- **An expression assigned to it** — `set({ entry: journals.entry })`, `values({ entry: now() })`, `excluded()` of a column sealed under another purpose: `the encrypted column 'entry' of 'journals' takes a plain value, encrypted before it is bound, or excluded() of the same column — any other expression would store whatever the database computes, in the clear`.
- **`columns(...).from(select)` into it**: `columns(...).from(select) cannot fill the encrypted column 'entry' — the select's rows are stored as the database computes them, never encrypted; insert the rows with values() instead`.

### Anything that compares rows — `QueryBuildError`

Equal plaintexts never compare equal at the server, so a de-duplicating or grouping clause over the column would be valid SQL with a silently wrong answer. Each is refused when the clause is added, naming the verb, the column and the consequence — `distinct()`: `distinct() cannot use the encrypted column 'entry' — ciphertext is randomised per encryption, so equal plaintexts never collapse into one row; de-duplicate in the application, or leave the column out of the select list`. The same shape, with its own consequence, for:

| Clause | Consequence named |
|---|---|
| `distinctOn(journals.entry)` | `never collapse into one row; de-duplicate in the application` |
| `groupBy(journals.entry)` | `never share a group; group in the application` |
| `union()` over a projection holding it, either side | `never collapse into one row; use unionAll(), or leave the column out of the select list` |
| `intersect()` / `intersectAll()` | `do not compare equal and the operation cannot reliably retain matching plaintexts; leave the column out of the select list` |
| `except()` / `exceptAll()` | `do not compare equal and the operation cannot reliably exclude matching plaintexts; leave the column out of the select list` |

`unionAll()` is the one set operation allowed over an encrypted projection — it concatenates without testing equality.

The same rule reaches an upsert's conflict target. **`onConflict(journals.entry)`** is refused at the type level and at the call — `onConflict() cannot target the encrypted column 'entry' of 'journals' — ciphertext is randomised per encryption, so equal plaintexts never collide on a unique index and the arm would never fire; keep a deterministic searchable column beside it, such as a keyed digest of the plaintext, and name that instead` — because a unique index over the token column sees a different token for every write of the same plaintext: the insert lands twice, the `do nothing` or `do update` arm never runs, and the logical uniqueness the index was meant to hold is silently gone. The remedy is a companion column that is deterministic for equal plaintexts — a keyed digest of the email, say — with the unique index on *it*, and `onConflict()` naming it. A unique constraint or index declared on the encrypted column itself — `.unique()`, `.index()`, or the table-level forms — is refused at declaration for the same reason; one that exists only in the database is the same hazard unrefused, and `onConflictOnConstraint(name)` names a constraint the builder cannot see into: keep such constraints on the companion column too.

### Into a template

A tagged template or `sql` fragment binds as written and never encrypts or decrypts, so the column and its binds cannot cross into one:

- **The column itself** — `` sql`… ${journals.entry} …` ``: `the encrypted column 'entry' of 'journals' cannot be spliced into a tagged template or sql fragment — the template binds as written and never encrypts, so it would compute over the ciphertext or compare a plaintext against it in the clear; read the rows and work in the application`.
- **A column set still holding it** — `${journals.$except(journals.mood)}`: `the column set over 'journals' holds the encrypted column 'entry' — a tagged template reads its ciphertext as it is and never decrypts; exclude it with $except(...)`.
- **A statement carrying an encrypted bind** — a select whose `with()` carries a write of the column, spliced as a subquery — a `SqlCompilationError` when the template compiles: `a statement that binds an encrypted column's value cannot be spliced into a tagged template: the template path binds parameters as written and never encrypts them — run the statement through the builder, which encrypts at execution`.

Where a search, an ordering or a report over the plaintext is genuinely needed, keep a searchable column beside the encrypted one — a hash, a derived category, a truncated prefix — and read the rows to work on the plaintext in the application.

---

## The purpose contract

Every token an encrypted column stores is sealed under an Encryption module purpose — the mechanism `Lockbox.forPurpose(...)` exposes, described on [Purposes](../../encryption/purposes.md). The column's purpose is either the one you pin with `encrypted({ purpose })`, used verbatim, or a default derived from the declaration's **SQL names** — the table name, the schema when the table declares one, and the column name after the table's [column naming](../schema/declaring-tables.md#column-naming) has been applied:

| Declaration | Purpose |
|---|---|
| `entry: text().encrypted()` on `table('journals', …)` | `database.column:journals.entry` |
| `privateNote: text().encrypted()` under the default snake_case naming | `database.column:journals.private_note` |
| The same `entry` on `table('journals', …, { schema: 'tenant' })` | `database.column:tenant.journals.entry` |
| `entry` on a table literally named `tenant.journals` | `database.column:tenant\.journals.entry` |
| `entry` through `alias(journals, 'j')` | `database.column:journals.entry` — the alias is query-local; the owner is the declared table |
| `mood: jsonb<Mood>().encrypted({ purpose: 'journals.mood' })` | `journals.mood` — untouched |

The escaping in the `tenant.journals` row is what keeps the paths honest: a dot inside a name becomes `\.` and a backslash becomes `\\`, so `tenant.journals` as a table name and `journals` under the schema `tenant` derive two different purposes and their tokens never decrypt as each other's. A name holding neither character derives exactly the path it reads as.

The consequences follow from the purpose being per column:

- Two tables of the same name in two schemas are two columns to the Encryption module — a token lifted from one cannot be read as the other's, by the same application with the same keys.
- Two columns of one table derive two purposes, so a token moved between them does not decrypt — unless both were pinned to the same explicit purpose, which makes them one purpose to the Encryption module.
- Explicit purposes are ordinary purposes: pick them outside the `database.` prefix so intent stays legible, and treat them as locked in once data is written — see [Renaming is a purpose change](#renaming-is-a-purpose-change).

---

## Working with the tokens yourself

The builder is the only path that encrypts and decrypts. The raw verbs, `batch()` and the tagged templates see the column as it is stored — a `select` hands back the token, an `insert` binds whatever you give it — and they never touch a cipher. That is the manual path, and it interoperates exactly because the purpose is a plain Encryption module purpose: `Lockbox.forPurpose(purpose).decrypt(token)` reads what the builder wrote, and `.encrypt(plaintext)` writes what the builder reads.

```typescript
// Illustrative — assumes the journals table from Declaring
import { db } from 'voltis/database';
import { Lockbox } from 'voltis/encryption';
import { PrototypeSafeJson } from 'voltis/utilities';

const entries = Lockbox.forPurpose('database.column:journals.entry');
const moods = Lockbox.forPurpose('journals.mood');

// The raw path reads the column as stored: one token per cell.
const stored = await db().sql<{ id: number; entry: string; mood: string | null }>`
    select id, entry, mood from journals where id = ${entryId}
`.first();

if (stored !== null)
{
    const entry = await entries.decrypt(stored.entry);
    // → 'a private note'

    // The faithful read of a JSON column: decrypt, then the prototype-safe parse the builder uses.
    const mood = stored.mood === null
        ? null
        : PrototypeSafeJson.parse<Mood>(await moods.decrypt(stored.mood), { dangerousKeys: 'strip' });
}

// A token sealed by hand is what the builder reads back.
const token = await entries.encrypt('written by hand');

await db().sql`update journals set entry = ${token} where id = ${entryId}`.affected();
```

The details of that round trip that matter:

- **`decryptJson()` is not the builder's read path.** `Lockbox.forPurpose(purpose).decryptJson(token)` decodes the same token, but with a plain `JSON.parse` — it skips the prototype-safe strip. Decrypt and hand the text to [`PrototypeSafeJson.parse`](../../utilities/prototype-safe-json.md#parsejsontext-options) with `dangerousKeys: 'strip'` to read exactly what the builder would.
- **No AAD.** The builder calls `encrypt(plaintext)` with no additional authenticated data, so a manual `decrypt(token)` passes none either — see [Column-bound, not row-bound](#column-bound-not-row-bound) for what that means.

A statement that binds an encrypted column's value cannot be spliced into a template, and the column cannot be interpolated into one ([Into a template](#into-a-template)) — the two paths meet only through `Lockbox`.

---

## Column-bound, not row-bound

The purpose binds a token to its **column**: a token moved to another column, to another table, or to the same table name under another schema will not decrypt, and the read fails with `ColumnDecryptionError`. It does not bind the token to its row — a token copied between two rows of the same column **does** decrypt, and reads as the plaintext of the row it was copied from. No per-row AAD is added: a row binding would need the row's own identity in the AAD, which the column purpose deliberately does not carry.

Where a row binding matters — an attacker who can write to the column must not be able to lift one row's value into another — encrypt the value yourself with `Lockbox` and AAD, store the token in an ordinary `text()` column, and decrypt with the same AAD on the way out. That pattern is on [Additional authenticated data — row-bound values you encrypt yourself](../../encryption/aad.md#row-bound-values-you-encrypt-yourself).

---

## Renaming is a purpose change

The default purpose is built from the names — `database.column:<schema>.<table>.<column>` — so it moves with them. Rename the column, the table or its schema in the declaration, and every stored token was sealed under a purpose the renamed column does not derive: the first read fails with `ColumnDecryptionError`, on every row. **Pin the purpose before renaming**, to the name the tokens were sealed under:

```typescript
// Illustrative — the column was declared `entry: text().encrypted()` and its rows are sealed
// under 'database.column:journals.entry'; the property and the SQL column become `body`.
import { foreignId, idPrimaryKey, table, text } from 'voltis/database';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const journals = table('journals', {
    id: idPrimaryKey(),
    userId: foreignId(() => users.id).unique(),
    body: text().encrypted({ purpose: 'database.column:journals.entry' }),
});
```

Renaming only the property while keeping the SQL name — `body: text('entry').encrypted()` — changes nothing, because the purpose is derived from the SQL names, not the property. Once a purpose is pinned it is as locked in as any other: moving the data to a new purpose is a migration, and the patterns for it — running both purposes in parallel, or a controlled re-encryption sweep — are on [Purposes — renaming or rotating a purpose](../../encryption/purposes.md#renaming-or-rotating-a-purpose).

---

## Key rotation

An encrypted column rotates with the application's keys, not on its own. After `APP_KEY` is rotated with the previous key listed in `APP_PREVIOUS_KEYS`, every stored token keeps reading — the token's own key identifier finds the key it was sealed with — and every new write seals under the current key, so a rewritten row moves to the new key by itself. A token sealed under a key the application does not hold fails with `ColumnDecryptionError` — list the key in `APP_PREVIOUS_KEYS` again, and drop it only once no stored token references it. The workflow is on [Key rotation](../../encryption/key-rotation.md).

When a policy needs every stored token on the current key, sweep the table: every write seals under the current key, so writing each row's own value back re-encrypts it.

```typescript
// Illustrative — assumes the journals table from Declaring
import { db } from 'voltis/database';

for await (const batch of db().from(journals).select(journals.id, journals.entry, journals.mood).chunk(500))
{
    for (const row of batch)
    {
        await db().update(journals)
            .set({ entry: row.entry, mood: row.mood })
            .where(journals.id.eq(row.id))
            .execute();
    }
}
```

The builder hands back plaintext, so it cannot tell you which rows still need the sweep. To skip the rows already on the current key, read the tokens through the raw path and ask `Lockbox.usesCurrentKey(token)` before rewriting:

```typescript
// Illustrative — assumes the journals table from Declaring
import { db } from 'voltis/database';
import { Lockbox } from 'voltis/encryption';

const entries = Lockbox.forPurpose('database.column:journals.entry');
const ids = await db().from(journals).where(journals.id.gt(lastSweptId)).limit(500).pluck(journals.id);
const tokens = await db().sql<{ id: number; entry: string }>`select id, entry from journals where id = any(${ids})`;

for (const row of tokens)
{
    if (Lockbox.usesCurrentKey(row.entry))
    {
        continue;
    }

    await db().update(journals)
        .set({ entry: await entries.decrypt(row.entry) })
        .where(journals.id.eq(row.id))
        .execute();
}
```

---

## Failures

A cell that cannot be decrypted fails the whole read with `ColumnDecryptionError` — a silent `null` would hide corruption or a missing key behind an absent value. The error carries `code: "database-column-decryption-failed"` and `column`, the cell's **output path**: `entry` in a flat row, `journal.entry` in a row nested under the `journal` alias. It never carries the cell — neither the token nor any plaintext appears in the message:

```
The value in encrypted column 'entry' could not be decrypted: the stored token is invalid or tampered with, was encrypted under a key this application no longer holds, or belongs to another column's purpose (values withheld by Voltis).
```

The message is the same for every reason; `cause` says which:

- **The token does not decrypt** — sealed under another column's purpose (another column, another table, another schema, or a rename that was not pinned), tampered with, sealed under a key the application does not hold, or not a token at all (plaintext written through a raw verb): `cause` is the Encryption module's own error — `TamperedPayloadError` for a token sealed under another purpose or failing authentication, `KeyNotFoundError` for a key the application does not hold, `InvalidPayloadError` for text that is not a well-formed token.
- **The cell is not a string** — the declaration sits over a column that is not `text`, or a raw write stored a number or a document: refused before any cipher work, with no `cause`.
- **A JSON column's plaintext is not JSON** — a token sealed by hand with `encrypt('not a document')` under the column's purpose: the token decrypts and the parse then fails, with the parse error as `cause`.

```typescript
// Illustrative — assumes the journals table from Declaring
import { ColumnDecryptionError, db } from 'voltis/database';

try
{
    await db().from(journals).get();
}
catch (error)
{
    if (error instanceof ColumnDecryptionError)
    {
        const path: string = error.column;
        // → 'entry' — the column, never the cell
    }

    throw error;
}
```

Inside a stream, the failure lands on the pull that assembled the cell: that `next()` rejects with `ColumnDecryptionError`, the stream closes, and the rows it had already handed out stay handed out. The connection is probed before it goes back to the pool — a decryption failure is the client's, not the socket's. `ColumnDecryptionError` extends `DatabaseError` like the rest of the [error family](../errors.md#columndecryptionerror), so a handler mapping catches it as it catches any of them.

A unit-of-work commit reads the rows its INSERTs return the same way. A returned cell that does not decrypt — a trigger or a rule that rewrote the stored token, say — fails an INSERT the commit ran on its own with [`CommitIntegrityError`](../errors.md#commitintegrityerror) (`rolledBack: false`) instead, carrying `ColumnDecryptionError` as its `cause`, since that INSERT has stood; inside a transaction the INSERT rolls back and `ColumnDecryptionError` propagates as itself.

---

## Inspection shows plaintext

Encryption happens after compilation, so a compiled statement is inspectable **as written** and never sent as written:

- `toSql()` returns the `CompiledStatement` with the plaintext still at its bind position, and `encryptedParameters` — one entry per bind headed for an encrypted column, with its 1-based `index` and the column's purpose — marks which positions the execution boundary will replace with tokens. A statement with no encrypted bind carries no `encryptedParameters` at all.
- `toDebugSql()` and `dumpDebugSql()` render the plaintext inline as a literal.
- `dump()` writes the text and a parameter *count* — no value, encrypted or not.

```typescript
// Illustrative — assumes the journals table from Declaring
import { db } from 'voltis/database';

const compiled = db().insert(journals).values({ userId: 1, entry: 'a private note' }).toSql();
// compiled.parameters         → [1, 'a private note']
// compiled.encryptedParameters → [{ index: 2, encryption: { purpose: 'database.column:journals.entry', plaintextKind: 'text' } }]

const rendered = db().insert(journals).values({ userId: 1, entry: 'a private note' }).toDebugSql();
// → insert into "journals" ("user_id", "entry") values (1, 'a private note')
```

Treat a dumped or rendered statement carrying an encrypted column as the sensitive text it is: it shows what was written, which is exactly what the database will never hold. What a builder shows and what it never shows is on [Inspecting and explaining](./debugging.md#what-inspection-never-shows).

---

## Related

- [Column types — encrypted columns](../schema/columns.md#encrypted-columns) — where `.encrypted()` sits among the families and the shared modifiers.
- [Writing — encrypted columns](./writing.md#encrypted-columns) — plain values in `values()` and `set()`, and why a source expression cannot fill one.
- [Inspecting and explaining](./debugging.md#what-inspection-never-shows) — `toSql()`, `toDebugSql()` and `dump()` beside an encrypted bind.
- [The Lockbox facade — `forPurpose`](../../encryption/lockbox.md#lockboxforpurposepurpose) — the manual path that reads and writes the same tokens.
- [Purposes — renaming or rotating a purpose](../../encryption/purposes.md#renaming-or-rotating-a-purpose) — the migration patterns a pinned purpose eventually needs.
- [Errors — `ColumnDecryptionError`](../errors.md#columndecryptionerror) — the resolution steps for each cause.
- [Constraints and indexes](../schema/constraints-and-indexes.md) — why an encrypted column takes no unique constraint or index, and the table-level helpers that refuse one.
- [Keys and relations — foreign keys](../schema/keys-and-relations.md#foreign-keys) — why an encrypted column carries no reference.

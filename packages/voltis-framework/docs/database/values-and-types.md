# Values and types

Everything that crosses the database boundary is drawn from one honest, enumerable value domain — the values you bind going out, and the values a row carries coming back. This page is the contract for both directions: what you may send, and exactly what each Postgres type arrives back as.

The headline rule to internalise early: **precision beats convenience**. A Postgres `bigint` or `numeric` arrives as a *string*, because JavaScript's `number` would silently corrupt it. Everything else about the type map follows the same principle.

---

## The value domain

Every bindable value — and every value inside a returned row — is a `DatabaseValue`:

```typescript
export type DatabaseValue =
    | string
    | number
    | bigint
    | boolean
    | null
    | Date
    | Instant
    | LocalDate
    | LocalDateTime
    | LocalTime
    | Uint8Array
    | readonly DatabaseValue[]
    | { readonly [key: string]: DatabaseValue };
```

The four datetime types are the framework's own immutable primitives from [`voltis/datetime`](../datetime/index.md) — matched to what each temporal column *means*, and the honest fix for a classic corruption class: a JS `Date` is an *instant*, so it can represent `timestamptz` but silently lies about the zone-free types (`date` read as local midnight shifts a day across deployments in different timezones).

The deliberate exclusions:

- **`undefined` is not a value.** SQL has one absence, `NULL`, and `null` is its spelling. `undefined` is rejected at the type level *and* loudly at compile time on every path — a named value, a positional element (including array holes), a template interpolation — with `SqlCompilationError` telling you to use `null`. The query builder makes the same refusal for a comparand, an `in()` list element or a `values()` / `set()` cell, as a `QueryBuildError` naming the call or the column. A silently-dropped `undefined` is how a `where` clause quietly stops filtering; Voltis refuses to guess.
- **A string holding a lone surrogate or a NUL character is not a value.** A lone surrogate is half of a UTF-16 pair — left behind when text is cut mid-character, or decoded from a JSON escape such as `"\ud800"` — and it has no UTF-8 form, so the text cannot be sent as written. A NUL character (`U+0000`) is one PostgreSQL stores in no text and no JSON document. A string holding either is refused before the statement reaches a connection, whether it is bound alone, inside an array, or anywhere in a JSON document, as a key or a value at any depth, and it is never repaired: a repaired string would not be the one you validated. The SQL text itself is not checked. See [Unicode and encoding](#unicode-and-encoding) for where each refusal fires.
- **No driver-specific wrapper types.** The rows the verbs, the tagged templates and the query builder hand back are plain values — strings, numbers, the immutable datetime primitives, byte arrays, nested arrays and objects — with no behaviour attached. The primitives are value types (`toJSON()` serialises them as their ISO forms), never live objects. The ORM's repositories are the one exception by design: a row a [table repository](./orm/table-repositories.md) hands back holds its cells under the same type map, but inside a request it is a tracked object that belongs to that request, usable only there (outside any request scope it comes back untracked) — see [Where state lives](./orm/where-state-lives.md).

---

## Sending values

Each `DatabaseValue` shape has one wire meaning:

| You bind | Postgres receives |
|---|---|
| `string` | text (also the honest way to send exact `bigint` / `numeric` values) |
| `number` | the numeric literal |
| `bigint` | the exact integer — full precision, beyond 2⁵³ included |
| `boolean` | `true` / `false` |
| `null` | SQL `NULL` |
| `Instant` / `LocalDateTime` / `LocalDate` / `LocalTime` | **native temporal literals** (`2026-08-26T13:45:00.123Z`, `2026-08-26`, `13:45:00.123`) — never JSON; the driver serialises them before pg can mistake them for documents. A year past 9999 is sent unsigned (`10000-01-01T…`), as Postgres writes it (see below) |
| `Date` | the timestamp — still accepted for ecosystem interop, though no row ever carries one back |
| `Uint8Array` | `bytea` bytes |
| `readonly DatabaseValue[]` | **one Postgres array value** — a single bind, never expanded into an IN-list |
| plain object | JSON (for `json` / `jsonb` columns) |

**Years past 9999 round-trip, years before 1 do not.** An `Instant` writes a year past 9999 in ISO 8601's expanded form, `+010000-01-01T…`, whose sign Postgres would read as a time zone offset and refuse, so the driver sends it unsigned, `10000-01-01T…`, the form Postgres writes such a year in itself; `LocalDate` and `LocalDateTime` write those years unsigned already. Every temporal type then round-trips up to the latest `Instant`, 13 September 275760, in `timestamptz`, `timestamp` and `date` columns alike. A year before 1 is sent with its minus sign, which Postgres refuses with a data exception (SQLSTATE `22xxx`), as it refuses any year before 1 written that way; reading one back fails too, as a BC value (below).

The array behaviour is worth pausing on — it pairs with `= any(...)` instead of `in (...)`:

```typescript
import { DB } from 'voltis/database';

const ids = [3, 7, 42];
const users = await DB.select('select * from users where id = any(:ids)', { ids });
// One statement shape no matter how many ids — the array is ONE bound parameter.
```

Because the array is a single bind, the statement text never changes with the list's length — no dynamic placeholder generation, and the server sees one stable statement shape however many values you pass.

As with any bound parameter, the column (or an explicit cast) establishes the Postgres type the value is read as.

---

## The Postgres type map

Voltis **pins its own parsers** for the precision-critical scalars rather than trusting the underlying driver's defaults — so a driver upgrade can never silently change what a column comes back as. The remaining types deliberately delegate to the driver's battle-tested parsers. The contract, both halves:

### Pinned scalars

| Postgres type | Arrives as | Why |
|---|---|---|
| `int2`, `int4` | `number` | Always exact within `number`'s integer range. |
| `int8` (`bigint`, `bigserial`, `count(*)`) | `string` | Beyond 2⁵³ a `number` loses integer precision — no silent loss, ever. |
| `float4`, `float8` | `number` | IEEE 754 is the honest form for floats. |
| `numeric` / `decimal` | `string` | Arbitrary precision cannot survive `number`. |
| `boolean` | `boolean` | |
| `json`, `jsonb` | the parsed value | Objects, arrays, and scalars come back as themselves — **prototype-safe** (see below). A number is a JavaScript `number`, so one with more significant digits than it holds (about 15 to 17) arrives rounded, `12345678901234567890` as `12345678901234567000`, and one past its range as `Infinity` or `0`; a repository key keeps the stored number ([Table repositories — How keys are matched](./orm/table-repositories.md#how-keys-are-matched)). |
| `timestamptz` | `Instant` | An absolute point in time — the one temporal type a JS `Date` also represents honestly. |
| `timestamp` | `LocalDateTime` | A zone-free wall datetime. The driver's default parser reads it in the **process-local** zone — a deployment-dependent reading — which is why it is pinned. |
| `date` | `LocalDate` | A calendar date. The driver's default parser builds a `Date` at local midnight, so non-UTC deployments would read dates **a day off**. |
| `time` | `LocalTime` | A wall time, millisecond precision. |
| `text`, `varchar`, `char(n)`, `uuid` | `string` | Identity — pinned so the contract is explicit. |

> **json / jsonb reads are prototype-safe.** jsonb columns hold user-submitted documents by design, so every read — scalar `json` / `jsonb` and the elements of `json[]` / `jsonb[]` alike — runs through [`PrototypeSafeJson`](../utilities/prototype-safe-json.md) with the **strip** action: an own `__proto__` key, or a `constructor` key whose object value owns `prototype`, is removed before the value leaves the driver. A stored document containing one of those keys arrives without them (a deliberate, documented security normalisation — the removed shapes are pollution vectors, not usable data), and a planted document can never make its row unreadable or hand a later `Object.assign` / deep-merge something to detonate. Innocent shapes — a `"constructor"` string field, a standalone `"prototype"` key — pass untouched. The write side is unaffected: what you bind is what is stored. A repository still tells a row keyed by such a document from one keyed by what is left of it ([Table repositories — How keys are matched](./orm/table-repositories.md#how-keys-are-matched)).

> **Temporal reads are strict, and strictly honest.** Fractional seconds carry **millisecond** precision — the resolution of `Instant`, `LocalDateTime` and `LocalTime` — so a column holding microseconds (Postgres's default, precision 6) reads back truncated to three digits. Declare temporal columns at **precision 3** and every round trip is exact; see [Temporal precision](#temporal-precision-declare-columns-at-precision-3) below, because this is the one place a server-generated value can quietly stop equalling itself. Values the primitives cannot represent — `infinity` / `-infinity`, BC dates, a `date` or `timestamp` after 13 September 275760 (the latest `LocalDate`; Postgres stores dates to the year 5874897), and `time`'s `24:00:00` — **fail loud** with `UnrepresentableTemporalValueError` rather than being silently bent into a nearby value; the query rejects and the connection survives. In the row a unit-of-work commit's INSERT returns — from a column default of `'infinity'`, say — the failure arrives as the `cause` of [`CommitIntegrityError`](./errors.md#commitintegrityerror) when the commit ran that INSERT on its own, since that INSERT has run and its row stands, or may, and as itself, the INSERT rolled back, inside a transaction. No cast can help there, since the commit reads back its own returned row, so the remedy is what the column stores: `NULL`, not `'infinity'`, for an open bound. The session pins `datestyle=ISO` at establishment so the text forms these parsers read are negotiated, never a server locale's. On the write side the primitives bind as **native temporal literals** — a `date` column stores a real date, never a JSON string.

### Temporal precision: declare columns at precision 3

Postgres stores `timestamptz`, `timestamp` and `time` at **microsecond** precision by default — precision 6. Voltis's datetime primitives carry **milliseconds**. Those two facts meet in exactly one place: a value generated *by the server* and then read back.

- **Every value Voltis writes is exact.** The primitives bind as millisecond literals (`2026-01-01T12:00:00.123Z`), the column stores precisely that, and it reads back equal. Comparisons against a value your code holds — `gt`, `between`, `eq` with `Instant.now()` or a request value — run at the server, at full precision, against your exact value. All of these work at any column precision.
- **A server-generated value is not.** `default now()`, `now()` inside a statement, `clock_timestamp()` and triggers write microseconds (`.123456`). The primitive reads `.123`, so the value you now hold is no longer the value in the row: `where(users.updatedAt.eq(row.updatedAt))` matches **nothing**, and every read-then-compare on such a column — an optimistic-concurrency check, "rows since this row" — silently misses.

The fix is the column's own precision. Declare temporal columns at **precision 3** — `timestamptz(3)` in the declaration, and `timestamptz(3)` in the DDL — and the server rounds whatever it generates to milliseconds on write — nothing is ever stored that the primitives cannot carry back:

```sql
create table users (
    id         bigint generated always as identity primary key,
    created_at timestamptz(3) not null default now(),
    updated_at timestamptz(3) not null default now()
);
```

`timestamp(3)` and `time(3)` work the same way; `date` has no fractional part. What precision 3 gives up is ordering between rows written within the same millisecond — which nothing should depend on, and which keyset pagination already settles with its primary-key tie-breaker.

When a column must stay at precision 6 — a table another writer owns — these rules keep you safe: compare with `gt` / `gte` / `lt` / `lte` against values your code holds rather than `eq` against a value read from that column; use a version column, not a timestamp, for optimistic concurrency; and cast `::text` in a raw statement when the full six digits matter to you. **Keyset pagination is exact at either precision**: `paginate()` and `chunk()` carry a temporal boundary as the server's own literal, never through the primitives, so a walk over a precision-6 column visits every row exactly once.

> **Microsecond precision for the datetime primitives — *Not yet implemented*.** The millisecond ceiling belongs to `Instant`, `LocalDateTime` and `LocalTime`, not to the database: Postgres stores and returns all six digits today, and the query builder already carries them where it must. A later release lifts the primitives to microseconds. From that release on, a precision-6 column round-trips exactly, `eq()` against a value read back from a `default now()` column holds at any precision, and the precision-3 guidance above becomes a choice rather than a rule. **Until then, treat precision 3 as the contract** — it is the one setting under which every read-then-compare is exact today.

### Delegated types (same contract, driver-parsed)

| Postgres type | Arrives as | Note |
|---|---|---|
| `timetz` | `string` | A time-of-day with an offset — a shape even Postgres's documentation discourages; no primitive represents it honestly, so it stays raw. |
| `bytea` | `Uint8Array` | Concretely a Node `Buffer`, which **is** a `Uint8Array`. |
| arrays (`int4[]`, `text[]`, …) | a JavaScript array | Element conversions follow the element type's own row above — `int8[]` is an array of *strings*, and the temporal arrays (`date[]`, `time[]`, `timestamp[]`, `timestamptz[]`) arrive as arrays of the same primitives as their scalars. A JavaScript array holds no bounds, so an array whose lower bound is not 1, such as `'[0:0]={owner}'`, arrives as its elements alone, and sent back as an array it is stored with a lower bound of 1. Repository keys keep the bounds ([Table repositories — How keys are matched](./orm/table-repositories.md#how-keys-are-matched)). |
| `citext` | `string` | An extension type whose OID is assigned per database, so it cannot be pinned statically. |

### Column families and declared decodes

The query builder types every column from its declaration rather than from a lens you write: `integer()` cells are `number`, `bigint()` cells are `string` under exactly this map, `timestamptz()` cells are `Instant`, `jsonb<Shape>()` cells are your shape. Where the map's string rule is inconvenient, the declaration carries the decode — `bigint().asNumber()` decodes under a safe-integer guard and refuses a value it cannot carry rather than rounding it; `bigint().asBigInt()` decodes exactly. See [Column types](./schema/columns.md) for every family and its cell type, and [Declaring tables](./schema/declaring-tables.md) for how a declaration becomes a row type.

### Why `int8` and `numeric` stay strings

`count(*)` is an `int8`. A `bigserial` primary key is an `int8`. Money-ish `numeric` columns carry more precision than a double. All three look like numbers right up until they silently aren't:

```typescript
// numeric survives arithmetic that IEEE 754 cannot represent:
await DB.scalar('select 0.1::numeric + 0.2::numeric');
// → "0.3" — exactly. (0.1 + 0.2 in JavaScript is 0.30000000000000004.)

// An int8 beyond 2^53 arrives intact:
await DB.scalar('select 9007199254740993::int8');
// → "9007199254740993" — a number would have quietly become …992.
```

When *you* know the range is safe, say so in SQL — the cast is the explicit, per-call-site opt-in:

```typescript
const total = await DB.scalar<number>('select count(*)::int from users');
// → 12 — int4 arrives as a number
```

Or convert in code once the value is in hand: `Number(value)` when the range is known-safe, `BigInt(value)` for full-precision integer arithmetic.

---

## Typing your rows

Every read verb takes a row type parameter — a **typed lens, not validation**:

```typescript
import { DB } from 'voltis/database';
import type { Instant } from 'voltis/datetime';

type UserRow = {
    id: string;          // bigserial → int8 → string, per the map above
    email: string;
    active: boolean;
    last_seen_at: Instant | null;  // timestamptz → Instant, per the map above
};

const users = await DB.select<UserRow>('select id, email, active, last_seen_at from users');
// users: readonly UserRow[]
```

Things to know:

- **Nothing checks the shape at runtime.** The generic asserts what you believe the SQL produces; if the statement selects different columns, the lie is yours. Write row types that follow the type map — an `int8` field is a `string`, a nullable column is `| null`.
- **Declare row types with `type`, not `interface`.** The constraint behind the generic is `Record<string, DatabaseValue>`, and TypeScript grants the implicit index signature that satisfies it to type *aliases* only — an `interface UserRow { … }` will not compile as a row type. This is a TypeScript structural rule, not a Voltis choice.
- **The query builder needs no lens.** A `table()` declaration *is* the row type: `typeof users.$row` (or `InferRow<typeof users>`) is inferred from the columns, follows this type map automatically, and is what `db().from(users).get()` returns — no assertion, nothing to keep in step with the SQL. The lens above is for SQL text you write yourself; when you want the row shape of a declared table in a signature, name it from the declaration. See [Declaring tables](./schema/declaring-tables.md#the-tables-metadata).

---

## Unicode and encoding

Voltis is UTF-8 end to end, and the database boundary negotiates it explicitly: every session pins `client_encoding=UTF8` at [establishment](./connections.md) — never left to a server or locale default. Text round-trips byte-faithfully, emoji and combining marks included:

```typescript
await DB.insert('insert into notes (body) values (:body)', { body: 'wired 🙂 é päö 中' });
const note = await DB.scalar<string>('select body from notes limit 1');
// → "wired 🙂 é päö 中" — the same UTF-8 bytes that were sent
```

**Two client-side refusals: a lone surrogate and a NUL.** Emoji and every other character outside the Basic Multilingual Plane are a *pair* of UTF-16 code units in a JavaScript string, and well-formed text round-trips exactly — emoji, joined sequences, skin tones and combining marks included. Half a pair alone has no UTF-8 form. A NUL character (`U+0000`) has one, but PostgreSQL stores none in text or in a JSON document: the server refuses a text parameter holding one as an invalid byte sequence (SQLSTATE `22021`), and a document holding one as an unsupported escape (`22P05`). So a string holding either is refused before anything is sent, as a call-site error rather than a server failure:

| Where the string is bound | Refused with |
|---|---|
| A builder comparand, an `in()` list, a `values()` or `set()` cell, a JSON document's keys and strings included | `QueryBuildError`, at the call — except an [encrypted column's](./query-builder/encrypted-columns.md) cell, refused as the statement compiles with `SqlCompilationError` |
| A positional or named parameter, a template interpolation, a JSON document's keys and strings included | `SqlCompilationError`, naming the position or the name; a template interpolation's refusal does not say which one |
| A bind an expression builds itself — full-text search text, a JSON key or path, a `stringAgg()` delimiter | `SqlCompilationError`, as the statement compiles, naming the placeholder |
| A pagination cursor edited to carry either | [`InvalidCursorError`](./errors.md#invalidcursorerror), like any unusable cursor |

A comparand's refusal reads:

```
The query cannot be built: a string holding a lone surrogate is not a database
value — a lone surrogate, half of a UTF-16 pair, has no UTF-8 form, so the text
cannot be sent as written; check it with isWellFormed() before binding, or
replace such characters deliberately with toWellFormed()
```

and a NUL's:

```
The query cannot be built: a string holding a NUL character is not a database
value — PostgreSQL stores no NUL character (U+0000) in text or in a JSON
document; remove it before binding, or bind the value as bytes (a Uint8Array)
for a bytea column
```

A NUL is ordinary in bytes: a `Uint8Array` holding zero bytes is bound as it is, and a `bytea` column stores it.

Because the refusal happens before the statement reaches a connection, it never puts a transaction into Postgres's aborted state. Caught inside the callback, it leaves the transaction usable, and the transaction commits as normal. Left uncaught, it leaves the callback, and `transaction()` rolls back as it does for any throw.

Text from outside the process can carry either: a JSON body's `\ud800` escape parses to a lone surrogate, and its `\u0000` escape, or a form's `%00`, to a NUL. `v.string()` refuses a NUL as a field error before any rule runs (see [Schemas and fields — a NUL character](../validation/schemas-and-fields.md#vstring-allownulcharacter--a-nul-character)), unless the field allows one. It does not refuse a lone surrogate, so check untrusted text with `String.prototype.isWellFormed()` before it reaches a query, or replace the lone surrogates with U+FFFD yourself, deliberately, with `toWellFormed()`. Left alone, it reaches the builder as a `QueryBuildError`, which is a server error rather than a validation failure. The [database validation rules](../validation/database-rules.md#the-value-check) refuse either as a field error in the fields they check.

The refusal covers bound values. SQL text you write, whether a raw statement or a `sql` template's own text, and identifiers are sent as written, so keep lone surrogates and NULs out of anything you splice into SQL as text.

A plain object bound as a JSON document is checked the same way, through its own enumerable keys and its strings at any depth. Every key is checked whatever its value, so a key holding a lone surrogate or a NUL is refused even when its value is one `JSON.stringify` would drop, such as `undefined` or a function. Unchecked, a lone surrogate there would be written as an unpaired `\ud800` escape, which a `jsonb` column refuses at the server (`QueryExecutionError`, SQLSTATE `22P02`), aborting a transaction around it, and which a `json` column stores but cannot extract on the server (`->>` fails with that same `22P02`). The refusal names the document as one, `a JSON document holding a string with a lone surrogate`, inside the sentence of the path that bound it — from a raw verb, for example: `Named parameter :note is a JSON document holding a string with a lone surrogate, not a database value — …`. A value inside the document that writes itself through its own `toJSON()`, such as a datetime primitive or a `Date`, is sent as it writes itself, and bytes hold no text, so neither is walked.

---

## Related

- [Running queries](./running-queries.md) — the verbs these values flow through, and the parameter-binding rules.
- [Tagged templates](./tagged-templates.md) — the same value domain, bound per interpolation.
- [Connections](./connections.md) — where `client_encoding=UTF8` is pinned, and the rest of session establishment.
- [Declaring tables](./schema/declaring-tables.md) — `table()` declarations: one typed column per property, and a row type inferred instead of asserted.
- [Column types](./schema/columns.md) — every column helper with the cell type it arrives as, and the declared decodes for `bigint`.
- [Errors](./errors.md) — `SqlCompilationError` for `undefined` values, lone surrogates and NULs, `QueryExecutionError` for server-side rejections, `UnrepresentableTemporalValueError` for temporal values outside the primitives' domain.
- [DateTime](../datetime/index.md) — the datetime primitives themselves: construction, arithmetic, formatting, and the `Clock` facade.
- [Where state lives](./orm/where-state-lives.md) — why a row a repository hands back belongs to its request, and how to copy its values out to hand them on.
- [ORM — Safety](./orm/safety.md) — the ORM's guarantees in one place, among them how a repository's writes and finders meet the lone-surrogate and NUL rules on this page.

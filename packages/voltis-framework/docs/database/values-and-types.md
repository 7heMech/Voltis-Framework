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

Two deliberate exclusions:

- **`undefined` is not a value.** SQL has one absence, `NULL`, and `null` is its spelling. `undefined` is rejected at the type level *and* loudly at compile time on every path — a named value, a positional element (including array holes), a template interpolation — with `SqlCompilationError` telling you to use `null`. A silently-dropped `undefined` is how a `where` clause quietly stops filtering; Voltis refuses to guess.
- **No driver-specific wrapper types.** Rows are plain values — strings, numbers, the immutable datetime primitives, byte arrays, nested arrays and objects — with no ORM-ish behaviour attached. The primitives are value types (`toJSON()` serialises them as their ISO forms), never live objects.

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
| `Instant` / `LocalDateTime` / `LocalDate` / `LocalTime` | **native temporal literals** (`2026-08-26T13:45:00.123Z`, `2026-08-26`, `13:45:00.123`) — never JSON; the driver serialises them before pg can mistake them for documents |
| `Date` | the timestamp — still accepted for ecosystem interop, though no row ever carries one back |
| `Uint8Array` | `bytea` bytes |
| `readonly DatabaseValue[]` | **one Postgres array value** — a single bind, never expanded into an IN-list |
| plain object | JSON (for `json` / `jsonb` columns) |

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
| `json`, `jsonb` | the parsed value | Objects, arrays, and scalars come back as themselves — **prototype-safe** (see below). |
| `timestamptz` | `Instant` | An absolute point in time — the one temporal type a JS `Date` also represents honestly. |
| `timestamp` | `LocalDateTime` | A zone-free wall datetime. Delegation used to interpret it in the **process-local** zone — a deployment-dependent reading. |
| `date` | `LocalDate` | A calendar date. Delegation built a `Date` at local midnight, so non-UTC deployments read dates **a day off**. |
| `time` | `LocalTime` | A wall time, millisecond precision. |
| `text`, `varchar`, `char(n)`, `uuid` | `string` | Identity — pinned so the contract is explicit. |

> **json / jsonb reads are prototype-safe.** jsonb columns hold user-submitted documents by design, so every read — scalar `json` / `jsonb` and the elements of `json[]` / `jsonb[]` alike — runs through [`PrototypeSafeJson`](../utilities/prototype-safe-json.md) with the **strip** action: an own `__proto__` key, or a `constructor` key whose object value owns `prototype`, is removed before the value leaves the driver. A stored document containing one of those keys arrives without them (a deliberate, documented security normalisation — the removed shapes are pollution vectors, not usable data), and a planted document can never make its row unreadable or hand a later `Object.assign` / deep-merge something to detonate. Innocent shapes — a `"constructor"` string field, a standalone `"prototype"` key — pass untouched. The write side is unaffected: what you bind is what is stored.

> **Temporal reads are strict, and strictly honest.** Fractional seconds carry **millisecond** precision — Postgres microseconds truncate to the primitives' resolution (cast `::text` when full microseconds matter). Values the primitives cannot represent — `infinity` / `-infinity`, BC dates, and `time`'s `24:00:00` — **fail loud** with `UnrepresentableTemporalValueError` rather than being silently bent into a nearby value; the query rejects and the connection survives. The session pins `datestyle=ISO` at establishment so the text forms these parsers read are negotiated, never a server locale's. On the write side the primitives bind as **native temporal literals** — a `date` column stores a real date, never a JSON string.

### Delegated types (same contract, driver-parsed)

| Postgres type | Arrives as | Note |
|---|---|---|
| `timetz` | `string` | A time-of-day with an offset — a shape even Postgres's documentation discourages; no primitive represents it honestly, so it stays raw. |
| `bytea` | `Uint8Array` | Concretely a Node `Buffer`, which **is** a `Uint8Array`. |
| arrays (`int4[]`, `text[]`, …) | a JavaScript array | Element conversions follow the element type's own row above — `int8[]` is an array of *strings*, and the temporal arrays (`date[]`, `time[]`, `timestamp[]`, `timestamptz[]`) arrive as arrays of the same primitives as their scalars. |
| `citext` | `string` | An extension type whose OID is assigned per database, so it cannot be pinned statically. |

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

Two things to know:

- **Nothing checks the shape at runtime.** The generic asserts what you believe the SQL produces; if the statement selects different columns, the lie is yours. Write row types that follow the type map — an `int8` field is a `string`, a nullable column is `| null`.
- **Declare row types with `type`, not `interface`.** The constraint behind the generic is `Record<string, DatabaseValue>`, and TypeScript grants the implicit index signature that satisfies it to type *aliases* only — an `interface UserRow { … }` will not compile as a row type. This is a TypeScript structural rule, not a Voltis choice.

---

## Unicode and encoding

Voltis is UTF-8 end to end, and the database boundary negotiates it explicitly: every session pins `client_encoding=UTF8` at establishment — never left to a server or locale default. Text round-trips byte-faithfully, emoji and combining marks included:

```typescript
await DB.insert('insert into notes (body) values (:body)', { body: 'wired 🙂 é päö 中' });
const note = await DB.scalar<string>('select body from notes limit 1');
// → "wired 🙂 é päö 中" — the same UTF-8 bytes that were sent
```

**One server-side edge:** Postgres text types cannot store `U+0000` (NUL). A text parameter containing one is rejected by the *server* as a query failure (`QueryExecutionError`) — the connection survives, nothing is corrupted, and the value is never silently truncated. Strip or encode NULs before binding if your input can carry them; `bytea` (`Uint8Array`) is the honest home for arbitrary bytes.

---

## Related

- [Running queries](./running-queries.md) — the verbs these values flow through, and the parameter-binding rules.
- [Tagged templates](./tagged-templates.md) — the same value domain, bound per interpolation.
- [Connections](./connections.md) — where `client_encoding=UTF8` is pinned, and the rest of session establishment.
- [Errors](./errors.md) — `SqlCompilationError` for `undefined` values, `QueryExecutionError` for server-side rejections, `UnrepresentableTemporalValueError` for temporal values outside the primitives' domain.
- [DateTime](../datetime/index.md) — the datetime primitives themselves: construction, arithmetic, formatting, and the `Clock` facade.

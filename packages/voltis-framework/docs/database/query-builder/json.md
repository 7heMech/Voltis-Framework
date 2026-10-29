# JSON columns

A `jsonb<Shape>()` or `json<Shape>()` column holds a document, and the builder addresses it as a **whole** (equality, containment, key tests), by a **leaf** inside it (a typed comparison that casts by what you compare against), and by **rewriting** it in place from `update().set(...)`. The shape you declare is a lens over the document — it types every `field()` key and every leaf, and nothing checks the stored document against it.

The examples assume the `users` table from [Declaring tables](../schema/declaring-tables.md#declaring-a-table), whose `settings` column is `jsonb<UserSettings>().nullable()`.

---

## jsonb and json

Both helpers declare the same family over a shape — the declaration itself is on [Column types](../schema/columns.md#json). What differs is the operator set, and the builder mirrors the server exactly: `jsonb` has the whole surface, while `json` has what Postgres gives the type and nothing more — path access, `arrayLength()`, and one visible cast to the rest. Prefer `jsonb()` unless the exact text of the document must be preserved.

| Member | `jsonb` | `json` |
|---|---|---|
| `field(key)` \| `path(...keys)` | yes | yes — the document is read as `document::jsonb` first |
| `arrayLength()` | yes — `jsonb_array_length` | yes — `json_array_length` |
| `toJsonb()` | yes | yes — `document::jsonb`, with the whole `jsonb` surface |
| `isNull()` \| `isNotNull()` | yes | yes |
| `eq` \| `ne` \| `in` \| `notIn` \| `isDistinctFrom` \| `isNotDistinctFrom` \| `asc` \| `desc` | yes | refused |
| `contains` \| `containedBy` \| `hasKey` \| `hasAnyKey` \| `hasAllKeys` \| `pathExists` | yes | refused |
| `setField` \| `setPath` \| `merge` \| `removeKey` \| `removePath` | yes | refused |

A refused member is refused twice. In the types it is `never`, so the call does not compile (`This expression is not callable.`); at runtime the same call throws `QueryBuildError` by name, so a JavaScript caller meets the same wall:

```
The query cannot be built: eq() is not available on a json column — the json type has no equality, ordering, containment, key or update operators; declare the column jsonb(), or read it as jsonb with toJsonb()
```

`setField()` delegates to `setPath()`, so its refusal names `setPath()`. `cast(expression, json())` narrows an expression exactly as a `json` column is narrowed, and `cast(expression, jsonb())` widens it — see [Casting](./expressions.md#casting).

A `json` column that needs a `jsonb` operator reads itself as `jsonb` with `toJsonb()`:

```typescript
// modules/Webhooks/Infrastructure/Persistence/Schema/WebhookEventsTable.ts
import { idPrimaryKey, json, jsonb, table, text } from 'voltis/database';

type WebhookPayload = {
    event: string;
    attempts: number;
};

export const webhookEvents = table('webhook_events', {
    id: idPrimaryKey(),
    source: text(),
    payload: json<WebhookPayload>(),   // kept as the exact text received
    tags: jsonb<string[]>(),           // an array-shaped document
});
```

```typescript
// Illustrative — assumes the webhookEvents table above
import { db } from 'voltis/database';

const paid = await db().from(webhookEvents)
    .where(webhookEvents.payload.toJsonb().contains({ event: 'order.paid' }))
    .count();
// → where "webhook_events"."payload"::jsonb @> $1::jsonb
```

---

## Leaves and paths

`field(key)` descends by one key and `path(...keys)` by several; the keys are bound, never spliced into the SQL. `field()` takes a key of the declared shape and types the leaf `Shape[Key] | null`; `path()` takes any strings and types the leaf `unknown`, and `path()` with no key at all is refused with `path() needs at least one key`. On a `json` column the descent is over `document::jsonb`, so the leaf keeps its full comparison surface either way.

A leaf compares and orders — `eq` / `ne` / `in` / `notIn` / `isDistinctFrom` / `isNotDistinctFrom`, `isNull()` / `isNotNull()`, `gt` / `gte` / `lt` / `lte` / `between` / `notBetween`, `asc()` / `desc()` — and it compares **as jsonb**, with the comparand cast by its runtime type:

| You compare against | The comparand becomes |
|---|---|
| a `number` or `bigint` | `to_jsonb($n::numeric)` |
| a `boolean` | `to_jsonb($n::boolean)` |
| a `string` | `to_jsonb($n::text)` |
| a plain object or an array | `$n::jsonb` — encoded as JSON text |
| a `Date`, bytes or a datetime primitive | `to_jsonb($n::text)` — the scalar text cast |
| `null` in `isDistinctFrom()` / `isNotDistinctFrom()` | a plain SQL `NULL` |

This is why the descent is `->` rather than `->>`: the text form would compare `"41" > "9"` as text and get it wrong, while `to_jsonb(9::numeric)` compares as a number.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const darkMode = await db().from(users)
    .where(users.settings.field('theme').eq('dark'))
    .get();
// → where ("users"."settings" -> $1::text) = to_jsonb($2::text)

const retried = await db().from(webhookEvents)
    .where(webhookEvents.payload.field('attempts').gte(3))
    .count();
// → where ("webhook_events"."payload"::jsonb -> $1::text) >= to_jsonb($2::numeric)

const withEmail = await db().from(users)
    .where(users.settings.path('notifications', 'email').isNotNull())
    .get();
// → where ("users"."settings" #> $1::text[]) is not null

const themes = await db().from(users)
    .select(users.id, users.settings.field('theme').as('theme'))
    .get();
// → themes[0].theme: 'light' | 'dark' | null
```

A leaf's `in()` binds one `jsonb[]` array, each element JSON-encoded, so a string element parses as a JSON string: `users.settings.field('theme').in(['light', 'dark'])` compiles to `("users"."settings" -> $1::text) = any($2::jsonb[])`.

A leaf selected into a row needs an output key — give it `.as(name)` — and arrives as the parsed value, exactly as a `jsonb` cell does. A leaf is a **value, not a document**: the document operators are not on it. To reach them on a nested document, cast the leaf back — `cast(users.settings.path('recent'), jsonb()).arrayLength()` compiles to `jsonb_array_length(("users"."settings" -> $1::text)::jsonb)`.

---

## Documents

A `jsonb` column compares as a whole with the operators every column has — `eq` / `ne` / `in` / `notIn` / `isDistinctFrom` / `isNotDistinctFrom` — and orders with `asc()` / `desc()`. The document you compare against is encoded as JSON text and bound under a `::jsonb` cast, an `in()` list as one `jsonb[]` bind, and a `null` given to the null-safe pair stays a plain SQL `NULL` — the absent value, never the JSON document `null`.

The operators only `jsonb` has bind a document, a key, a key list or a path the same way:

| Member | Compiles to | Asks |
|---|---|---|
| `contains(partial)` | `document @> $1::jsonb` | does the document contain this fragment? |
| `containedBy(whole)` | `document <@ $1::jsonb` | is the document contained in this one? |
| `hasKey(key)` | `document ? $1` | is this top-level key present? |
| `hasAnyKey(keys)` | `document ?\| $1::text[]` | is any of these keys present? |
| `hasAllKeys(keys)` | `document ?& $1::text[]` | are all of these keys present? |
| `pathExists(jsonPath)` | `document @? $1::jsonpath` | does this SQL/JSON path yield anything? |
| `arrayLength()` | `jsonb_array_length(document)` | how many elements? — `number \| null`, on `json` too |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const subscribed = await db().from(users)
    .where(users.settings.contains({ newsletter: true }))
    .get();
// → where "users"."settings" @> $1::jsonb   with $1 = '{"newsletter":true}'

const themed = await db().from(users)
    .where(users.settings.hasKey('theme'))
    .count();

const exact = await db().from(users)
    .where(users.settings.eq({ theme: 'dark', newsletter: true }))
    .get();
// → where "users"."settings" = $1::jsonb

const tagCounts = await db().from(webhookEvents)
    .select(webhookEvents.id, webhookEvents.tags.arrayLength().as('tagCount'))
    .get();
// → tagCounts[0].tagCount: number | null
```

`contains()` and `containedBy()` are typed `Partial<Shape> & DatabaseValue`: a key the shape declares must carry its declared type, but a key outside the shape is not refused by the types — the fragment is checked against the shape, not confined to it. `hasKey()`, `hasAnyKey()`, `hasAllKeys()` and `pathExists()` take plain strings, and the path given to `pathExists()` is parsed by the server.

---

## Rewrites

The update expressions produce the **new document** for `update().set(...)`: each one is an expression over the column, so it lands in `set()` like any other expression assigned to a column (the update verb itself is on [Writing](./writing.md#update)).

| Member | Compiles to |
|---|---|
| `setField(key, value)` | `jsonb_set(document, $1::text[], $2::jsonb)` — a key of the shape, a value of that key's type |
| `setPath(keys, value)` | `jsonb_set(document, $1::text[], $2::jsonb)` — the whole path as one text array |
| `merge(partial)` | `document \|\| $1::jsonb` — the server's concatenation, which merges the top level only; typed like `contains()`, checked against the shape rather than confined to it |
| `removeKey(key)` | `document - $1` |
| `removePath(keys)` | `document #- $1::text[]` |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().update(users)
    .set({ settings: users.settings.setField('theme', 'dark') })
    .where(users.id.eq(1))
    .execute();
// → update "users" set "settings" = jsonb_set("users"."settings", $1::text[], $2::jsonb) where "users"."id" = $3

await db().update(users)
    .set({ settings: users.settings.merge({ newsletter: false }) })
    .where(users.id.eq(1))
    .execute();
// → update "users" set "settings" = "users"."settings" || $1::jsonb where "users"."id" = $2

await db().update(users)
    .set({ settings: users.settings.removePath(['notifications', 'email']) })
    .where(users.id.eq(1))
    .execute();
// → update "users" set "settings" = "users"."settings" #- $1::text[] where "users"."id" = $2
```

Every rewrite is itself a `jsonb` expression with the whole surface, so rewrites chain: `users.settings.setField('theme', 'dark').removeKey('newsletter')` compiles to `jsonb_set(…) - $3`. Pair a rewrite with `returning(users.settings)` to read the new document back in the same round trip.

`setPath([], value)` and `removePath([])` are refused at the call — `setPath() needs at least one key` and `removePath() needs at least one key`. The value handed to `setPath()` and the fragment handed to `merge()` are encoded like any document (below).

---

## Shapes and safety

**The shape is a lens.** `jsonb<Shape>()` types `field()` keys, leaves, `setField()` values and the declared keys of a `contains()` fragment from the shape you declare, and a row's cell arrives typed `Shape | null` for a nullable column. Nothing validates the stored document against the shape — the row carries whatever the server holds. Write the shape as a type alias, the same convention as every row type ([Typing your rows](../values-and-types.md#typing-your-rows)). JSON has no date type: a `Date` or a datetime primitive inside a bound document is encoded as its ISO string and comes back from every read as that string, so type such a field `string` in the shape, not `Date` or `Instant`.

**A document is encoded once, at the bind.** Wherever a whole document is bound — a comparison, a containment test, a `values()` row, a `set()` assignment, the value given to `setPath()` or `merge()` — the builder encodes it as JSON text and casts it to the column's own type: `$n::jsonb` for a `jsonb` column, `$n::json` for a `json` column. This matters because the driver sends a string as it is and a JavaScript array as a Postgres array literal, neither of which is JSON: unencoded, `eq([])` would arrive as `{}` — the empty *object* — and match nothing.

**Only a plain object or array is a document.** A document is held to the [value domain](../values-and-types.md#the-value-domain): a class instance, a `Promise`, a function or `undefined` is refused with `QueryBuildError` at the call. An object literal written `{ __proto__: { admin: true } }` sets the literal's prototype rather than a key, so it is not a plain object and is refused the same way:

```
The query cannot be built: an instance of a class is not a database value — a bind takes a primitive, null, a datetime primitive, a Date, bytes, an array of these, or a plain object for a JSON column; an ordering, a builder or another class instance would reach the driver serialised as a JSON document
```

**Reads are prototype-safe.** Every `json` / `jsonb` cell — a whole document or a selected leaf — is parsed through [`PrototypeSafeJson`](../../utilities/prototype-safe-json.md) with the **strip** action: an own `__proto__` key, or a `constructor` key whose object value owns `prototype`, is removed before the value leaves the driver, so a stored document can never hand a later merge something to detonate, and a planted one can never make its row unreadable. The write side is untouched — a `__proto__` key placed as ordinary data is stored, and the server keeps holding it; it is stripped on the way back. See [The Postgres type map](../values-and-types.md#the-postgres-type-map).

**An encrypted JSON column is a token, not a document.** `jsonb<Shape>().encrypted()` and `json<Shape>().encrypted()` store ciphertext in a `text` column, so none of the operators on this page apply to it — see [Encrypted columns](./encrypted-columns.md).

---

## Not yet

- **A `json` column re-exposed through a named query keeps the full surface at the type level.** A named query's columns carry no SQL type, so `recent.payload.hasKey('event')` compiles; the runtime still knows the column is `json` and refuses the call by name, exactly as on the table.
- **A `bigint` inside a document is not encoded.** `JSON.stringify` has no form for it, so a document holding one — `{ count: 1n }` — throws a `TypeError` from the encoder at the bind, not a `QueryBuildError`. A `bigint` compared against a *leaf* is fine: it is lifted as `to_jsonb($n::numeric)`.
- **Array-shaped documents have no typed element access.** `field()` takes the shape's keys, and an array shape's keys are its property and method names (`length`, `map`, …) rather than its indexes, so `field('0')` on `jsonb<string[]>()` does not compile; a one-key `path('0')` compiles to `document -> $1::text` — a text key, which the server reads as an object field, not an index. A path of two or more keys compiles to `document #> $1::text[]`, whose digit elements the server does read as indexes, with the leaf typed `unknown`; `arrayLength()` measures the whole document.
- **Keys are typed by the shape in `field()` and `setField()` only.** `path()`, `setPath()`, `removeKey()`, `removePath()`, `hasKey()`, `hasAnyKey()` and `hasAllKeys()` take plain strings.

---

## Related

- [Column types — JSON](../schema/columns.md#json) — declaring `jsonb<Shape>()` and `json<Shape>()`, and the shared modifiers.
- [Operators by family — Derived values keep a family](./operators.md#derived-values-keep-a-family) — why a leaf or a rewrite keeps its operators, and how `cast()` changes them.
- [Writing — update](./writing.md#update) — `set()` with values and expressions, where a rewrite lands.
- [Values and types — The Postgres type map](../values-and-types.md#the-postgres-type-map) — what a `json` / `jsonb` cell arrives as, including the strip behaviour.
- [PrototypeSafeJson](../../utilities/prototype-safe-json.md) — the guard every JSON read runs through, and its strip and reject actions.

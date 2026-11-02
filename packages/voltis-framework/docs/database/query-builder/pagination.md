# Pagination

`paginate()` walks a select by **keyset**: the query's own ordering becomes the key, every page carries protected cursors to continue from either end, and a page costs one statement wherever it sits in the walk. `paginateByOffset()` is the **numbered-page** form for a UI that needs "page 7 of 40". This page covers both walks — the `Page` a keyset walk hands back and its invariant, how an ordering becomes a keyset, how cursors are protected and what binds them to a query, the two cursor refusals, and the offset form with its costs.

Each terminal has two forms. The **options forms** on this page take a bag — `paginate({ size, after })`, `paginateByOffset({ page, size })` — and resolve to a plain page. The **request forms** — `paginate(context.request, …)`, `paginateByOffset(context.request, …)` — read `?size=`, `?after=` / `?before=` and `?page=` from the request, validate them the framework's way, and resolve to a page that carries the links to its neighbours; their contract is the Pagination module's, on [Paginating requests](../../pagination/paginating-requests.md). What a page *is* — the `Page` and `OffsetPage` classes, the `Cursor` brand and the `CursorProtection` vocabulary — comes from `voltis/pagination`; the walk underneath is the same whichever form asked for it.

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

---

## Keyset pagination

`paginate(options)` is a terminal on a select: it runs the query for one page and resolves to a `Page`. The options:

| Option | Type | Meaning |
|---|---|---|
| `size` | `number` | Rows per page; a positive safe integer. |
| `after?` | `Cursor` | Walk forward from this cursor — a page's `nextCursor`. |
| `before?` | `Cursor` | Walk backward from this cursor — a page's `previousCursor`. At most one of `after` / `before`. |
| `cursor?` | `CursorProtection` | How this page's cursors are protected. Omitted ≡ the `pagination.cursor` setting — see [Cursors](#cursors). |
| `scope?` | `string` | A non-empty binding beyond the query — a tenant id, a user id — see [Cursors](#cursors). |

What comes back is a `Page<Row>` from `voltis/pagination` — `items`, `size`, `count`, `hasNext`, `hasPrevious`, `nextCursor`, `previousCursor`, plus `isEmpty()`, `through()` and the `{ data, meta }` envelope its `toJSON()` writes; the class is described field by field on [Page objects](../../pagination/page-objects.md#page--one-keyset-page). `Row` is the shape `get()` would return for the same query. The invariant every page honours: **`nextCursor` is non-null exactly when `hasNext` is true, and `previousCursor` is non-null exactly when `hasPrevious` is true** — absence never encodes anything but the end of the walk. The direction you walk is *observed*: the page is fetched one row over `size`. The direction you arrived from is *inferred* from the cursor you presented — a token means the page it was minted on existed — so the first forward page has `hasPrevious: false`.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const feed = db().from(users)
    .select(users.id, users.email, users.createdAt)
    .orderBy(users.createdAt.desc());

const first = await feed.paginate({ size: 20 });
// → Page<{ id: number; email: string; createdAt: Instant }>
//   first.hasPrevious === false and first.previousCursor === null — nothing was walked past

// nextCursor is `Cursor | null` while `after` takes a `Cursor`: narrow on the
// cursor (by the invariant, the same test as `hasNext`) before passing it on —
// a null handed to `after` is refused at the call, never read as "no cursor".
if (first.nextCursor !== null)
{
    const second = await feed.paginate({ size: 20, after: first.nextCursor });
    // → the next 20 rows in the same order; second.hasPrevious === true

    if (second.previousCursor !== null)
    {
        const back = await feed.paginate({ size: 20, before: second.previousCursor });
        // → the first page again — a backward page is handed back in the query's own order
    }
}
```

Over HTTP, hand the terminal the request instead. The request form reads `?size=` and `?after=` / `?before=` itself — a bad size is the ordinary `422`, a cursor the codec refuses is a `400` with the code `invalid_cursor` — and the page it resolves to carries the links to its neighbours, ready to write as it is:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables, and the router resolved in a module's boot()
import { db } from 'voltis/database';

router.get('/users', async (context) =>
{
    const page = await db().from(users)
        .orderBy(users.createdAt.desc())
        .paginate(context.request, { defaultSize: 20 });

    return context.response.json(page);
    // → { data, meta: { size, count, hasNext, hasPrevious, nextCursor, previousCursor }, links: { next, previous } }
});
```

Everything the request form reads, refuses and writes is on [Paginating requests](../../pagination/paginating-requests.md). A cursor that reaches the options form from a request string is not a `Cursor` at the type level — the brand exists so a plain string cannot pose as one by accident — so cast the value you carry in and let the codec verify it at runtime.

The rules of the walk:

- **A page is walked in one direction.** Passing both cursors is refused at the call:

  ```
  The query cannot be built: paginate() takes after or before, never both — a page is walked in one direction
  ```

- **A cursor's direction is load-bearing.** A `nextCursor` handed to `before`, or a `previousCursor` handed to `after`, is refused as `CursorDirectionError` — a `QueryBuildError` carrying `givenAs` and `mintedAs` — once the token has been decoded and matched to the query:

  ```
  The query cannot be built: the cursor given to before was minted as a nextCursor — pass it as after
  ```

- **The walk owns `limit` and `offset`.** A query carrying either is refused before anything runs:

  ```
  The query cannot be built: paginate() owns the query's limit and offset — remove limit() / offset() from the query
  ```

- **`size` is a positive safe integer** — `size takes a positive safe integer — received 0` names anything else. At runtime anything but a string handed to `after` / `before` — a `null`, a number — is refused before the codec sees it (`after takes a cursor minted by paginate() — received object`); whether a *string* is a valid cursor is the codec's question, answered as `InvalidCursorError` — see [Handling a bad cursor](#handling-a-bad-cursor).
- **An empty page reached through a cursor still honours the invariant.** When the rows beyond a cursor vanished between requests, the page comes back with no items, the flag for the direction walked is `false`, and the flag *back* is `true` with an **inclusive** cursor — one that re-fetches from the boundary row itself, so walking back lands on the page the cursor came from with nothing lost. An empty *first* page, reached through no cursor, carries neither flag nor cursor: there is no page on either side.
- **An invalid cursor costs no socket.** The cursor is decoded before any statement is compiled or any connection touched.
- **A page runs where a read runs** — the read side unless a transaction, a pin or sticky routing says otherwise, and a `with()` that carries a write makes the page write-natured like any select. See [Reading — Where a read runs](./reading.md#where-a-read-runs).

---

## Ordering into a keyset

The query's own `orderBy()` **is** the keyset. What the walk adds is the tie-breaker that makes every row unique — the first source's primary key, and, when the query inner- or cross-joins other declared tables, their primary keys after it:

- **No ordering at all** over a table with a primary key walks that key, ascending: `db().from(users).paginate({ size: 20 })` runs `order by "users"."id" asc`.
- **An explicit ordering** gets the primary key appended after it, in the direction of the last item you gave — `orderBy(users.createdAt.desc())` walks `order by "users"."created_at" desc, "users"."id" desc` — unless the ordering already ends in the key, in which case nothing is added.
- **A first source with no primary key** — a named query, a values list, a table declared without one — contributes no key of its own: without joins its explicit ordering is walked exactly as given, with nothing appended, and a keyless declared table that inner- or cross-joins other declared tables still gets their primary keys appended after its ordering (a named query or a values list cannot be the first source of a joined walk at all). With no ordering it is refused, naming both ways out:

  ```
  The query cannot be built: paginate() needs an ordering: order the query, or paginate a table source with a primary key
  ```

The page statement projects every key as a hidden entry, so the boundary row's values can be read even when the column is not in your `select()` — the hidden entries are stripped before the rows reach you — and the next page seeks to the boundary with a row-value comparison rather than counting rows past. For the `feed` above, the second page runs:

```sql
select "users"."id" as "c0", "users"."email" as "c1", "users"."created_at" as "c2",
       "users"."created_at"::text as "c3", "users"."id" as "c4"
from "users"
where ("users"."created_at", "users"."id") < ($1::timestamptz, $2)
order by "users"."created_at" desc, "users"."id" desc
limit $3
```

`$1` and `$2` are the boundary row's values as the cursor carried them and `$3` is `size + 1` — the over-fetch that answers `hasNext`. A temporal key's boundary travels as the server's own text (`::text` out, `::timestamptz` back), never through a datetime primitive, so the walk keeps the column's full precision — see [Temporal precision](../values-and-types.md#temporal-precision-declare-columns-at-precision-3).

Everything a keyset ordering must satisfy is shared with `chunk()` and lives on one page: every key never `NULL` (a nullable column, a column of a left-joined alias or an untyped expression is refused — the refusal names the ways out, not the offending item; `coalesce()` is the answer), no set operation, the join shapes a walk can key honestly, a declared table as the first source when the query joins, and the temporal rule above. See [Chunking — What every keyset walk requires](./chunking.md#what-every-keyset-walk-requires). These refusals are `paginate()`'s own:

- **A distinct query cannot be walked** — the hidden keyset columns the walk appends would change what the distinct collapses, so the page would hold rows the query itself would have merged:

  ```
  The query cannot be built: paginate() cannot walk a distinct query — the hidden keyset columns it appends would change what the distinct collapses; de-duplicate inside a named query and walk over that
  ```

  `paginateByOffset()` takes a distinct — see [Offset pagination](#offset-pagination).

- **A key value must ride a cursor.** These fire after the page has been fetched, while its cursors are minted, and each names the fix: a text key whose value exceeds 4 096 UTF-8 bytes (`a keyset ordering value longer than 4096 bytes cannot ride a cursor — order by a shorter key`); a `real` / `doublePrecision` key holding `NaN` or an infinity (`a keyset ordering value must be a finite number to ride a cursor`); a key that is not a scalar at all — a `jsonb`, array, `bytea` or vector expression (`a keyset ordering value must be a scalar — text, number, boolean or bigint; order by such a column to paginate`).

---

## Cursors

`Cursor` (from `voltis/pagination`) is a **branded string**: minted by `paginate()`, accepted back by it, and impossible to build from a plain string without an explicit cast. Userland only carries it between pages — in a response body, a query string, a client's memory. A cursor is a *position in one query's ordering*, and nothing else can be made of it.

What a cursor encodes is a payload: the boundary row's ordering values, tagged by kind so they round-trip as the values they were; the direction it was minted for; whether the boundary row itself is included (`true` only on the cursor an empty page hands back); and the **fingerprint** of the query it belongs to. A plain cursor decodes to a payload like:

```
{"version":1,"fingerprint":"4add4d14520ba9ec","direction":"after","inclusive":false,
 "cells":[{"t":"string","v":"2026-01-02 00:00:00+00"},{"t":"number","v":2}]}
```

Read it if you must; never build one.

### Protection

How that payload is protected on its way through the client is the `CursorProtection` value (from `voltis/pagination`) — the `cursor` setting in `config/pagination.ts`, overridable per call with `paginate({ cursor })` or `paginate(request, { cursor })`:

| Value | What a client can do with the cursor | Use it when |
|---|---|---|
| `'encrypted'` (the default) | Nothing: the ordering values are unreadable, the token is unforgeable, and it is bound to the query's fingerprint as AAD, so an intact token cannot be replayed against a differently shaped query. | The ordering values are not the client's to see — a column that is not selected, or one whose distribution a crafted cursor could probe. |
| `'signed'` | Read it, not change it: the payload stays readable (the client can decode it without the server), while forgery and replay against another shape are refused. | A client is meant to read the boundary and tampering must still fail loud. |
| `'plain'` | Read it and edit it: base64url of the payload, verified only for its shape and its fingerprint. | Inspection and debugging — nothing is verified, so only where the ordering values are the client's to see and to probe. |

```typescript
// Illustrative — the cursor setting inside config/pagination.ts
cursor: 'encrypted',            // 'encrypted' | 'signed' | 'plain'
```

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import { CursorProtection } from 'voltis/pagination';

// Signed cursors for this walk, whatever config/pagination.ts says.
const readable = await db().from(users).orderBy(users.id.asc()).paginate({ size: 20, cursor: CursorProtection.Signed });
```

The setting is validated at boot — see [Pagination — Configuration](../../pagination/configuration.md#what-gets-validated-at-boot) — and the per-call value at the call: `cursor takes one of 'encrypted', 'signed', 'plain' — received sealed`. Whatever the mode, every refusal of a cursor's validity is one `InvalidCursorError` with one message — the mode never leaks through the error. (A valid cursor handed to the wrong option is the one exception, refused by name as above.)

The encrypted and signed modes go through the Encryption module under the framework-minted purpose **`database.pagination-cursor`**, with the query's fingerprint as the AAD — the same `forPurpose()` machinery as every purpose you pick yourself, so the derived key is independent of every other purpose. See [Purposes — Framework-minted purposes](../../encryption/purposes.md#framework-minted-purposes) and [AAD](../../encryption/aad.md); a signed cursor's readable payload is the token's value segment, as [Signing — Reading a signed value on the client](../../encryption/signing.md#reading-a-signed-value-on-the-client) shows.

### A cursor is bound to the query's shape

The fingerprint is a hash of the query's **shape** — the row-determining clauses (`with`, the sources and joins, `where`, `groupBy`, `having`) and the resolved ordering, tie-breakers included — plus the `scope`. A cursor minted on one shape is refused by any other, in every mode: the plain mode compares the fingerprint, the protected modes fail the AAD first. Concretely:

- A **changed `where` shape**, a join added or removed, a different ordering or grouping — each invalidates every cursor in flight for that query, because the rows the cursor points into are not the same set.
- A **moved bind value does not**. Every bind is hashed with its value erased, so `where(users.createdAt.gt(thirtyDaysAgo))` computed per request keeps yesterday's cursors valid — the cursor is bound to the query, not to one evaluation of it.
- **The select list is not part of the shape.** Narrowing or widening what a page selects keeps its cursors valid.
- **A table source reduces to its identity** — name, schema, alias — so a column added to a declaration changes nothing, while two aliases of one table stay distinct.
- **The soft-delete filter is part of the `where`.** On a table declared with the `softDeletes` option, the predicate the builder adds to hide retired rows is in the shape. Declaring the option on a table therefore invalidates the cursors in flight for its queries that hide retired rows — a `withTrashed()` query reads the rows it read before and keeps accepting them — and a cursor minted under `withTrashed()` or `onlyTrashed()` is refused by the same query without it, and the reverse ([Soft deletes](./soft-deletes.md)).

### `scope` — binding a cursor beyond the query

One query often serves many callers: the same feed, filtered per tenant by a bind the fingerprint erases. `scope` is the application's binding beyond the query — a non-empty string that rides the fingerprint (and the AAD of a protected token), so a cursor minted under one scope is invalid under any other, and under none:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables, and a tenantId in hand
import { db } from 'voltis/database';

const page = await db().from(users)
    .where(users.teamId.eq(tenantId))
    .orderBy(users.createdAt.desc())
    .paginate({ size: 20, scope: `tenant:${tenantId}` });
// → a cursor from this page is refused under scope: 'tenant:other', and with no scope at all
```

An empty or non-string scope is refused at the call: `scope takes a non-empty string — received an empty string`.

### Key rotation

An encrypted or signed cursor carries the identifier (`kid`) of the key that produced it, so a rotation of `APP_KEY` that keeps the previous key in `APP_PREVIOUS_KEYS` leaves every cursor a client holds readable; a rotation that drops the producing key invalidates them all — each is refused as `InvalidCursorError`, and the client starts from the first page again. See [Key rotation — What rotation affects across the framework](../../encryption/key-rotation.md#what-rotation-affects-across-the-framework).

### Sizes

A token longer than 16 384 characters is refused before any mode looks at it; a text key value longer than 4 096 UTF-8 bytes cannot ride a cursor (the refusal at minting is under [Ordering into a keyset](#ordering-into-a-keyset)). A boundary is a key's value, never a document.

---

## Handling a bad cursor

A cursor `paginate()` refuses is one error, `InvalidCursorError` (code `database-cursor-invalid`), with **one fixed message and no `cause`**, whatever the reason — the one other cursor refusal, a genuine cursor sent in the wrong direction, is `CursorDirectionError`, named above and on [Errors — `CursorDirectionError`](../errors.md#cursordirectionerror):

```
The pagination cursor is invalid: it could not be decoded, it was issued for a different query or ordering, or it has been tampered with. Request the first page again.
```

The reasons it covers, none of them distinguished by the message: a token that could not be decrypted or whose signature does not verify (tampered, foreign, or minted under another protection mode); a token minted for another query shape, another ordering or another `scope`; a token over the size cap; a plain token outside base64url or not well-formed UTF-8; a payload that does not parse, is not a plain object, carries a prototype-pollution key, or holds a field outside its domain; a boundary with a different number of cells than the walk has keys, a cell of the wrong kind for its key, or a `bigint` cell that will not parse. Which check fired would tell a client which protection mode is in force and what it failed — exactly what the protected modes exist to withhold — so the class never says, and never threads the underlying failure as `cause`.

Consequently:

- **The walk is judged before the token.** A query the keyset cannot walk — a distinct, a nullable ordering, a refused join shape — fails as `QueryBuildError` on its shape, never as `InvalidCursorError`, whatever token was passed. An `InvalidCursorError` therefore always means the *cursor* is the problem.
- **The client's only move is to request the first page again.** A cursor is a position in one query's ordering; there is nothing to repair.
- **The request form needs none of what follows.** `paginate(context.request, …)` translates both refusals itself into the client-facing `InvalidCursorException` — a `400` with the code `invalid_cursor`, this error as its `cause` (as fixed and detail-free there as it is here) — so a route that hands the terminal its request writes no handler. See [Paginating requests — A refused cursor is a `400`](../../pagination/paginating-requests.md#a-refused-cursor-is-a-400).

For the options form, map it to a `400` once, app-wide. The request, not the database, is the problem, and the message is fixed and safe to echo:

```typescript
// shared/Interface/Exceptions/InvalidCursorExceptionHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
import { InvalidCursorError } from 'voltis/database';

export class InvalidCursorExceptionHandler extends HttpExceptionHandler
{
    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof InvalidCursorError)
        {
            return context.response.json({ error: error.message, code: error.code }, HttpStatus.BAD_REQUEST);
        }

        return null;
    }

    public override report(error: unknown, _context: Context): ExceptionReport
    {
        // A stale or edited cursor is a client mistake, not an incident — note it without a stack.
        return ExceptionReport.info('A pagination cursor was refused.', { error: String(error) });
    }
}
```

```typescript
// bootstrap/HttpKernel.ts
import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { InvalidCursorError } from 'voltis/database';
import { InvalidCursorExceptionHandler } from '@shared/Interface/Exceptions/InvalidCursorExceptionHandler';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        { exceptions: [InvalidCursorError], handler: InvalidCursorExceptionHandler },
    ];
}
```

A handler that already catches the database family can carry the branch instead — [Errors — Catching the whole family](../errors.md#catching-the-whole-family) shows the `InvalidCursorError` branch beside the availability and not-found ones. Catching it inline in the one route that pages is fine too; the point is that the mapping is a `400`, not the framework's `500` default.

---

## Offset pagination

`paginateByOffset(options)` is the numbered-page form — a `limit` / `offset` window over the query, with the bookkeeping done for you. The options:

| Option | Type | Meaning |
|---|---|---|
| `page` | `number` | 1-based; a positive safe integer. |
| `size` | `number` | Rows per page; a positive safe integer. |
| `withTotal?` | `boolean` | Run the query's own `count()` for `total`. Omitted ≡ `false`, and `total` is `null`. |

What comes back is an `OffsetPage<Row>` from `voltis/pagination` — `items`, `page`, `size`, `count`, `hasNext`, `hasPrevious`, `total`, and the facts derived from them: `lastPage`, `from` and `to`; the class is described on [Page objects](../../pagination/page-objects.md#offsetpage--one-numbered-page). Over HTTP, `paginateByOffset(context.request, { size: 20, withTotal: true })` reads `?page=` and `?size=` and links `first` / `previous` / `next` / `last` — see [Paginating requests](../../pagination/paginating-requests.md).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const third = await db().from(users)
    .orderBy(users.email.asc())
    .paginateByOffset({ page: 3, size: 20 });
// → limit 21 offset 40; third.hasPrevious === true because page > 1; third.total === null

const counted = await db().from(users)
    .orderBy(users.email.asc())
    .paginateByOffset({ page: 1, size: 20, withTotal: true });
// → counted.total is the whole set's count — a second statement, run only because it was asked for
```

- **`hasNext` comes from the over-fetch** — the window is `size + 1` rows, and one row past the page means a next page exists. **`hasPrevious` comes from the page number** — `true` exactly when `page > 1`.
- **`total` is `null` unless asked for.** `withTotal: true` runs the query's own `count()` — the whole set, not the page — as a second statement. Absence is stated, never guessed. Because of that second statement, a query whose `with` clause writes refuses `withTotal: true`, before any SQL — the write would run twice: `paginateByOffset() with withTotal runs the query twice, once for the page and once for its total, so the write in its with clause would run twice — run the write on its own first, with execute() or returning(), or leave withTotal off`.
- **The ordering needs to be deterministic, not `NULL`-free.** An offset window compares no rows, so a nullable ordering walks here where `paginate()` would refuse it, and the join-shape rules of a keyset walk do not apply — a right, full or lateral join pages (a joined query must still `select()` its columns: the nested row shape has no flat row to page). Every table source's primary key is appended as the tie-breaker, outer-joined tables included, so two requests for the same page agree on its rows; a plain `distinct()` takes no tie-breakers — the distinct row is its own identity, and the server refuses an ordering outside its select list. No ordering and no table with a primary key to fall back on is refused: `paginateByOffset() needs an ordering: order the query, or paginate a table source with a primary key`.
- **The window has a ceiling.** `page` and `size` are each positive safe integers, and the window's end — `page × size`, the position `to` reports — must stay one: `page 1099511627776 at size 1048576 lies past the safe-integer offset ceiling`. At runtime a non-boolean `withTotal` is refused rather than read as yes (`withTotal takes a boolean — received yes`), and a query carrying its own `limit()` / `offset()` is refused as it is for `paginate()`: `paginateByOffset() owns the query's limit and offset — remove limit() / offset() from the query`.

The costs are the ones every offset window has: a deep page makes the server walk and discard every row before it, and rows inserted or removed between two requests shift the window, so a row can appear on two pages or on none.

---

## Choosing

| | Keyset — `paginate()` | Offset — `paginateByOffset()` |
|---|---|---|
| Fits | Feeds, infinite scroll, API listings, exports a client resumes | Numbered pages, "jump to page 7", a page count in the UI |
| Position | An opaque cursor, bound to the query's shape and your `scope` | A page number anyone can type |
| Each page costs | One statement that seeks to the boundary | One statement that walks and discards `(page − 1) × size` rows first, plus a `count()` when `withTotal` is set |
| Under concurrent writes | A row inserted or removed behind the cursor neither repeats nor shifts what is still ahead | The window shifts: a row can repeat on the next page or vanish between two |
| Asks of the ordering | Never-`NULL` keys, no `distinct`, the keyset join shapes | Determinism only — a nullable ordering, a `distinct`, any join shape |
| Total | Run `count()` on the same builder when you need one | `withTotal: true` |
| Over HTTP | `paginate(context.request)` — `?size=`, `?after=` / `?before=`, links `next` / `previous` | `paginateByOffset(context.request)` — `?page=`, `?size=`, links `first` / `previous` / `next` / `last`, `url(n)` |

Keyset is the default choice for anything a client scrolls through; reach for offset when the interface itself is numbered pages. One property to keep in mind with either: a row whose ordering values change between two requests can be missed or seen twice — a property of walking a moving table in pages generally, not something the framework pins.

---

## Related

- [Chunking — What every keyset walk requires](./chunking.md#what-every-keyset-walk-requires) — the ordering rules `paginate()` shares with `chunk()`: never-null keys, join shapes, temporal boundaries.
- [Reading — Ordering](./reading.md#ordering) — `asc()` / `desc()`, `orderBy` versus `reorder`, and the ordering `paginate()` builds its keyset from.
- [Paginating requests](../../pagination/paginating-requests.md) — the request forms of both terminals: what they read, the `422` and `400` contracts, and the links they write.
- [Page objects](../../pagination/page-objects.md) — the `Page` and `OffsetPage` classes both forms resolve to, their derived facts, and `through()`.
- [The JSON envelope](../../pagination/json-envelope.md) — what `response.json(page)` writes, for the client that consumes it.
- [Pagination — Configuration](../../pagination/configuration.md) — the `cursor` setting beside `defaultSize`, `maxSize` and `maxLinkWindow` in `config/pagination.ts`.
- [ORM — Table repositories](../orm/table-repositories.md) — a repository query's `paginate()` and `paginateByOffset()`, the same walks, handing out the repository's objects — rows from a table repository, roots from an aggregate repository.
- [Purposes — Framework-minted purposes](../../encryption/purposes.md#framework-minted-purposes) — `database.pagination-cursor`, and why the cursor's key is independent of every purpose you pick.
- [Errors — `InvalidCursorError`](../errors.md#invalidcursorerror) and [`CursorDirectionError`](../errors.md#cursordirectionerror) — the two cursor refusals in the error family, with their codes and resolutions.
- [Exception handling — Global exception handlers](../../core-concepts/exception-handling.md#global-exception-handlers) — where the `400` mapping above is declared and how dispatch picks it.

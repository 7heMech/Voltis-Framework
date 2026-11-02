# Page objects

A page is an immutable value: the rows, the facts about them, and — for a page read from a request — the links to the pages around it. The classes, exported from `voltis/pagination`, cover the two walks and the two forms:

| Class | Built by | Carries |
|---|---|---|
| `Page<Row>` | `paginate(options)`, or you | The rows, the size, and the two cursors. |
| `OffsetPage<Row>` | `paginateByOffset(options)`, or you | The rows, the page number, the size, `hasNext`, the total — and the facts derived from them. |
| `LinkedPage<Row>` | `paginate(request, …)`, or `withLinks()` | A `Page` plus `links.next` / `links.previous`. |
| `LinkedOffsetPage<Row>` | `paginateByOffset(request, …)`, or `withLinks()` | An `OffsetPage` plus `links.first` / `previous` / `next` / `last`, and `url(n)` / `urlRange()`. |

A `LinkedPage` *is* a `Page` and a `LinkedOffsetPage` *is* an `OffsetPage`: anything written against the plain class takes the linked one. `Row` is the row type the query would return — the same shape `get()` gives — or whatever you built the page over.

---

## `Page` — one keyset page

| Field | Type | Meaning |
|---|---|---|
| `items` | `readonly Row[]` | The rows on this page — at most `size`, fewer on the last page. |
| `size` | `number` | The size that was asked for. |
| `count` | `number` | `items.length`. |
| `hasNext` | `boolean` | Whether rows exist beyond this page, forward. |
| `hasPrevious` | `boolean` | Whether rows exist beyond this page, backward. |
| `nextCursor` | `Cursor \| null` | The cursor to walk on from — present exactly when `hasNext`. |
| `previousCursor` | `Cursor \| null` | The cursor to walk back from — present exactly when `hasPrevious`. |

`isEmpty()` is `count === 0`. The flags are **derived from the cursors** — `hasNext` is `nextCursor !== null` and `hasPrevious` is `previousCursor !== null` — so the invariant every page honours cannot be broken by construction: absence never encodes anything but the end of the walk. What the direction flags mean, and why an empty page reached through a cursor still carries one back, is on [Query builder — Keyset pagination](../database/query-builder/pagination.md#keyset-pagination).

`Cursor` is a branded string: minted by the walk, carried by the client, and impossible to build from a plain string without an explicit cast. Its validity is the codec's question, never the page's — a page carries any string it was given.

---

## `OffsetPage` — one numbered page

| Field | Type | Meaning |
|---|---|---|
| `items` | `readonly Row[]` | The rows on this page. |
| `page` | `number` | 1-based. |
| `size` | `number` | The size that was asked for. |
| `count` | `number` | `items.length`. |
| `hasNext` | `boolean` | Whether a next page exists — the over-fetch's answer. |
| `hasPrevious` | `boolean` | `page > 1`. |
| `total` | `number \| null` | The whole set's count — `null` when none was asked for. |
| `lastPage` | `number \| null` | `ceil(total / size)`, never below `1` (an empty set still has a first page) — `null` with `total`. |
| `from` | `number \| null` | The 1-based position of the first row on the page — `null` on an empty page. |
| `to` | `number \| null` | The 1-based position of the last row — `null` on an empty page. |

`hasPrevious`, `lastPage`, `from` and `to` are derived; `hasNext` and `total` are carried as given. It follows that `total` is a **second statement at a second moment** — under concurrent writes it may disagree with the page's own `hasNext`, and the class reports both as they were observed rather than correcting one from the other. And absence is stated: a page built without a total has `total`, `lastPage` and — when empty — `from` and `to` as `null`, never a guess.

---

## `LinkedPage` and `LinkedOffsetPage`

A linked page adds the absolute URLs of its neighbours, built from the request it was read from:

```typescript
type KeysetPageLinks = {
    readonly next: string | null;       // present exactly when hasNext
    readonly previous: string | null;   // present exactly when hasPrevious
};

type OffsetPageLinks = {
    readonly first: string;             // page 1 always exists
    readonly previous: string | null;   // page - 1, when hasPrevious
    readonly next: string | null;       // page + 1, when hasNext
    readonly last: string | null;       // lastPage, when a total was asked for
};
```

A `LinkedOffsetPage` also names the URL of **any** page — a page control, a window of them:

```typescript
// Illustrative — `page` is a LinkedOffsetPage
page.url(7);                 // → "https://app.example.com/users?size=20&page=7"
page.urlRange(3, 7);         // → [{ page: 3, url: "…&page=3" }, …, { page: 7, url: "…&page=7" }]
```

Neither is clamped to `lastPage` — `url(99)` is a URL whatever the total, and the page number is judged when it is asked for, not when it is linked. `url()` takes a positive whole number and `urlRange()` two of them with `start` at most `end`; anything else is a `PaginationOptionError` naming `page`, `start` or `end`. A window is also at most `maxLinkWindow` pages wide — the setting, or the call's own `maxLinkWindow` option, `null` lifting it — because `lastPage` is the client's to grow through `?size=`; a wider window is refused naming `end`. How the URLs are formed — origin, forwarded prefix, the request's own query — and why the window is bounded are on [Links and URLs](./links-and-urls.md#urln-and-urlrange).

A `LinkedPage` holds its two links as plain strings and nothing else. A `LinkedOffsetPage` **retains its request** (through the URL builder `url(n)` links with) and keeps it out of sight: the builder sits in an ES private field, so `Object.keys(page)`, spread and any walker that ignores `toJSON()` — `response.xml()` included — see only the page's own fields, and `JSON.stringify` sees the envelope. Serialise to XML through the envelope: `context.response.xml(page.toJSON())`.

---

## `through(mapper)`

Every page maps its rows into a new page with identical meta and links — a projection, a redaction — without touching the paginator's facts:

```typescript
// Illustrative — `page` is a LinkedPage of rows from the users table in Declaring tables
const shaped = page.through((user) => ({ id: user.id, plan: user.plan, joinedAt: user.createdAt }));
// → a LinkedPage of { id, plan, joinedAt }: the same size, cursors and links; only the rows changed
return context.response.json(shaped);
```

`through()` is synchronous and maps in order with the index, exactly as `Array.prototype.map` does — an async mapper yields promises as items, so map first and await elsewhere. The original page is untouched. A `LinkedOffsetPage` keeps its URL builder through `through()`, so `url(n)` still works on the mapped page.

To shape the rows through a [resource](../core-concepts/http/resources.md), call the resource's `page()`: `UserResource.page(page)` maps every row through the page's own `through()`, so the result is the same kind of page with its envelope unchanged. Never pass the resource's `make` to `through()`: `page.through(UserResource.make)` detaches `make` from its class, and throws [`ResourceInvocationError`](../core-concepts/http/resources.md#resourceinvocationerror) at the first row. The types do not catch it, and an empty page hides the mistake until rows arrive.

---

## Building a page yourself

The classes are plain constructors. A page from another source — an in-memory list, an external API, a hand-rolled walk — is a `Page` or an `OffsetPage` built from fields, and it is linked the same way the builder's own pages are, through a page request's `withLinks()`:

```typescript
// Illustrative — `pageRequest` came from PaginationRequestReader.readOffset(); `rows` and `total` from your own source
import { OffsetPage } from 'voltis/pagination';

const page = new OffsetPage({
    items: rows,
    page: pageRequest.page,
    size: pageRequest.size,
    hasNext: rows.length === pageRequest.size && total > pageRequest.page * pageRequest.size,
    total: total,
});

return context.response.json(pageRequest.withLinks(page));
```

See [Paginating requests — Reading a request yourself](./paginating-requests.md#reading-a-request-yourself) for where a page request comes from.

### What a constructor refuses

A page can be built from values the type system never saw, so each constructor judges its fields to their honest domain and refuses with `PageInvariantError` naming the field:

| Field | Domain |
|---|---|
| `items` | An array. |
| `size`, `page` | A positive safe integer. |
| `items.length` | At most `size` — the over-fetch that answers `hasNext` is trimmed before a page is built. |
| `nextCursor`, `previousCursor` | A string, or `null`. |
| `hasNext` (offset) | A boolean, never read as truthy. |
| `total` | `null`, or a non-negative safe integer. |
| `page × size` (offset) | A safe integer — the window's end, and so `from` and `to`, must be honest numbers. |
| `links.next` / `links.previous` (`LinkedPage`) | A URL exactly when its cursor is present, `null` exactly when it is not. |
| `page + 1` (`LinkedOffsetPage`) | A safe integer whenever `hasNext` is true — a page at the safe-integer ceiling that reports a next page cannot link to it honestly, so it is refused. |

```
A page cannot be built: a page of size 2 cannot hold 3 items
```

It is a programming error at the construction site, never a client error: nothing a client sends reaches a page constructor unjudged.

---

## Reference

```typescript
class Page<Row>
{
    constructor(fields: PageFields<Row>);     // { items, size, nextCursor, previousCursor }
    readonly items: readonly Row[]; readonly size: number;
    readonly hasNext: boolean; readonly hasPrevious: boolean;
    readonly nextCursor: Cursor | null; readonly previousCursor: Cursor | null;
    get count(): number; isEmpty(): boolean;
    through<Mapped>(mapper: (item: Row, index: number) => Mapped): Page<Mapped>;
    toJSON(): PageEnvelope<Row>;              // { data, meta }
}

class OffsetPage<Row>
{
    constructor(fields: OffsetPageFields<Row>);  // { items, page, size, hasNext, total }
    readonly items: readonly Row[]; readonly page: number; readonly size: number;
    readonly hasNext: boolean; readonly hasPrevious: boolean;
    readonly total: number | null; readonly lastPage: number | null;
    readonly from: number | null; readonly to: number | null;
    get count(): number; isEmpty(): boolean;
    through<Mapped>(mapper: (item: Row, index: number) => Mapped): OffsetPage<Mapped>;
    toJSON(): OffsetPageEnvelope<Row>;        // { data, meta }
}

class LinkedPage<Row> extends Page<Row>
{
    constructor(fields: PageFields<Row>, links: KeysetPageLinks);
    readonly links: KeysetPageLinks;
    through<Mapped>(mapper): LinkedPage<Mapped>;
    toJSON(): LinkedPageEnvelope<Row>;        // { data, meta, links }
}

class LinkedOffsetPage<Row> extends OffsetPage<Row>
{
    // Built by the request forms and by OffsetPageRequest.withLinks(); its URL builder is not a public type.
    readonly links: OffsetPageLinks;
    url(page: number): string;
    urlRange(start: number, end: number): readonly { readonly page: number; readonly url: string }[];
    through<Mapped>(mapper): LinkedOffsetPage<Mapped>;
    toJSON(): LinkedOffsetPageEnvelope<Row>;  // { data, meta, links }
}
```

Every type above is exported from `voltis/pagination`: the field, meta, envelope and link types — `PageFields`, `OffsetPageFields`, `PageMeta`, `OffsetPageMeta`, `PageEnvelope`, `OffsetPageEnvelope`, `LinkedPageEnvelope`, `LinkedOffsetPageEnvelope`, `KeysetPageLinks`, `OffsetPageLinks` — and the `Cursor` brand, beside the request-side types `PageLinkOptions`, `PaginationParameterNames`, `KeysetPageRequestOptions`, `OffsetPageRequestOptions`, `KeysetPageRequest`, `OffsetPageRequest`, and the config types `PaginationConfigShape` and `PaginationSettingsFields`. The request classes are type-only exports (`import type`): the reader is the only thing that builds them. The one request-side type that lives elsewhere is `RequestPaginateOptions`, the keyset request form's option bag, exported from `voltis/database` because it adds the walk's own `cursor` and `scope`.

---

## Related

- [The JSON envelope](./json-envelope.md) — what `toJSON()` writes, key by key, for a client.
- [Resources](../core-concepts/http/resources.md) — `page()`, which maps a page's rows through a resource and keeps its kind, meta and links.
- [Paginating requests](./paginating-requests.md) — the request forms that build linked pages, and `withLinks()` for a page of your own.
- [Links and URLs](./links-and-urls.md) — how `links`, `url(n)` and `urlRange()` are formed.
- [Errors — `PageInvariantError`](./errors.md#pageinvarianterror) — the constructor refusals, with their messages.
- [Query builder — Pagination](../database/query-builder/pagination.md) — the walks that build these pages: keyset and offset, and their invariants.
- [XML requests and responses](../core-concepts/http/xml.md#sending-xml-responsexml-and-responsexmlraw) — `response.xml()`, which takes the envelope rather than the page.

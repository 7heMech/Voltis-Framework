# Pagination

Voltis paginates in one shape. Whether a page came from a keyset walk or a numbered window, the client sees one envelope — `{ data, meta }`, plus `links` when the page was read from a request — and one request contract: `?page=`, `?size=`, `?after=`, `?before=`. A front end reads `meta` for the facts and follows `links` for the neighbours; it never builds a page URL itself.

The query builder does the walking, and everything that touches SQL or a cursor's cryptography stays in the [Database module](../database/query-builder/pagination.md): the keyset walk, the cursor codec, the two terminals. This module owns what a page *is* and how a request asks for one: the page classes and their envelope, the request reader and its settings, and the links a page carries back to the client.

---

## At a glance

- **Two forms on the builder.** `paginate({ size })` and `paginateByOffset({ page, size })` take their options and hand back a `Page` or an `OffsetPage`. `paginate(context.request)` and `paginateByOffset(context.request)` read the request instead and hand back a `LinkedPage` or a `LinkedOffsetPage` — the same page plus the links to the pages around it. See [Paginating requests](./paginating-requests.md). A repository's queries paginate through the same terminals, in both forms, with the objects the repository hands out as the rows: see [Table repositories](../database/orm/table-repositories.md).
- **One envelope.** `context.response.json(page)` writes `{ data, meta, links }` with every key always present and every absence `null` — built for a Vue 3 single-page app, or any client, to consume without a schema of its own. See [The JSON envelope](./json-envelope.md).
- **One request contract**, validated the framework's way: a bad `?size=` or `?page=` is the ordinary `422` with the rule messages, a cursor the codec refuses is a `400` with the code `invalid_cursor`, and none of it needs a handler. See [Paginating requests — What the request is refused for](./paginating-requests.md#what-the-request-is-refused-for).
- **Links that match how the client reached the page** — the request's own origin, forwarded prefix and filters, with the page parameters written over them. `url(n)` and `urlRange()` name any numbered page. See [Links and URLs](./links-and-urls.md).
- **Page objects that know their facts** — `count`, `isEmpty()`, `lastPage`, `from`, `to` — and map their rows with `through()` while the meta and links stay put. See [Page objects](./page-objects.md).
- **One required file**, `config/pagination.ts`: the cursor protection and the page-size default and ceiling, validated at boot. See [Configuration](./configuration.md).
- **A small error family**, `PaginationError`, plus the one HTTP exception a client sees. See [Errors](./errors.md).

---

## A quick tour

A route that pages a table reads the request, runs the query, and writes the page:

```typescript
// modules/Users/Interface/Routes/users.routes.ts
// Illustrative — assumes a `users` table declared with table(), and the router resolved in a module's boot()
import type { Router } from 'voltis/http';
import { db } from 'voltis/database';

export function registerUserRoutes(router: Router): void
{
    router.get('/users', async (context) =>
    {
        const page = await db().from(users)
            .orderBy(users.createdAt.desc())
            .paginate(context.request, { defaultSize: 20 });

        return context.response.json(page);
    });
}
```

`GET /users?size=20` answers with the first page, and the client walks from there:

```json
{
    "data": [{ "id": 42, "email": "ada@example.com" }, { "id": 41, "email": "grace@example.com" }, …],
    "meta": {
        "size": 20,
        "count": 20,
        "hasNext": true,
        "hasPrevious": false,
        "nextCursor": "eyJ2IjoxLCJhbGciOiJhZXMtMjU2LWdjbSIsImtpZCI6…",
        "previousCursor": null
    },
    "links": {
        "next": "https://app.example.com/users?size=20&after=eyJ2IjoxLCJhbGciOiJhZXMtMjU2LWdjbSIsImtpZCI6…",
        "previous": null
    }
}
```

`?size=500` is a `422` naming `size`; a cursor the client edited is a `400` with the code `invalid_cursor`; and `links.next` is `null` on the last page. The numbered form, `paginateByOffset(context.request, { size: 20, withTotal: true })`, answers `?page=3` with `meta.total`, `meta.lastPage`, `meta.from` / `meta.to`, and `links.first` / `previous` / `next` / `last`.

No request in hand — a console command, a job, a service? The options forms take their values directly: `paginate({ size: 20, after })` returns a plain `Page` that serialises to `{ data, meta }`, and its cursor errors are the Database module's own. See [Query builder — Pagination](../database/query-builder/pagination.md).

---

## Reading order

1. [Paginating requests](./paginating-requests.md) — the request forms of `paginate()` and `paginateByOffset()`: what the request decides, the per-call options, the `422` and `400` contracts, and reading a request yourself.
2. [The JSON envelope](./json-envelope.md) — the exact wire shape for both forms, written for a single-page app that consumes it.
3. [Page objects](./page-objects.md) — `Page`, `OffsetPage`, `LinkedPage`, `LinkedOffsetPage`: fields, derived facts, invariants, `through()`, and building a page yourself.
4. [Links and URLs](./links-and-urls.md) — how a link is built from the request, the `links` options, and `url(n)` / `urlRange()`.
5. [Configuration](./configuration.md) — `config/pagination.ts` and what boot validates.
6. [Errors](./errors.md) — the `PaginationError` family and `InvalidCursorException`.

---

## Related

- [Query builder — Pagination](../database/query-builder/pagination.md) — the walk itself: ordering into a keyset, cursor protection and shape binding, the offset window and its costs, and the options forms' refusals.
- [Query builder — Chunking](../database/query-builder/chunking.md) — `chunk()`, the keyset walk that feeds a background job rather than a client.
- [Table repositories](../database/orm/table-repositories.md) — `paginate()` and `paginateByOffset()` on a repository's queries, whose pages hold its rows.
- [Resources](../core-concepts/http/resources.md) — `UserResource.page(page)`, which shapes a page's rows and keeps its envelope.
- [Database — Errors](../database/errors.md) — `InvalidCursorError` and `CursorDirectionError`, the two cursor refusals the request forms translate.

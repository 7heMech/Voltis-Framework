# The JSON envelope

`context.response.json(page)` writes one shape for every page: `data`, the rows; `meta`, the facts about them; and, for a page read from a request, `links`, the absolute URLs of the pages around it. Every key is always present and every absence is `null` — a client relies on the shape without a schema of its own, and never builds a page URL itself.

This page is written for the client that consumes the envelope — a Vue 3 single-page app is the shape Voltis is built around, and the sketch below is one — but the contract is the same for any consumer.

---

## The keyset envelope

`paginate(context.request, …)` answers with:

```json
{
    "data": [ { "id": 42, "email": "ada@example.com" }, { "id": 41, "email": "grace@example.com" } ],
    "meta": {
        "size": 20,
        "count": 2,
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

| `meta` key | Type | Meaning |
|---|---|---|
| `size` | number | The page size in force — what was asked for, not what came back. |
| `count` | number | How many rows `data` holds — at most `size`. |
| `hasNext` / `hasPrevious` | boolean | Whether a page exists in that direction. |
| `nextCursor` / `previousCursor` | string or `null` | The cursor for that direction — present exactly when the flag is `true`. |

`links.next` is present exactly when `hasNext`, `links.previous` exactly when `hasPrevious`. A cursor is opaque: carry it, never read it or build one. The page a walk reaches past the end comes back with `data: []` and `hasNext: false`, and still links back to the page it came from.

## The numbered envelope

`paginateByOffset(context.request, …)` answers with:

```json
{
    "data": [ { "id": 41, "email": "grace@example.com" }, { "id": 42, "email": "ada@example.com" }, … ],
    "meta": {
        "page": 3,
        "size": 20,
        "count": 20,
        "total": 143,
        "lastPage": 8,
        "from": 41,
        "to": 60,
        "hasNext": true,
        "hasPrevious": true
    },
    "links": {
        "first": "https://app.example.com/users?size=20&page=1",
        "previous": "https://app.example.com/users?size=20&page=2",
        "next": "https://app.example.com/users?size=20&page=4",
        "last": "https://app.example.com/users?size=20&page=8"
    }
}
```

| `meta` key | Type | Meaning |
|---|---|---|
| `page` | number | 1-based. |
| `size`, `count` | number | As above. |
| `total` | number or `null` | The whole set's count — `null` unless the route asked for it with `withTotal: true`. |
| `lastPage` | number or `null` | The last page number — `null` with `total`, never below `1`. |
| `from` / `to` | number or `null` | The 1-based positions of the first and last row on the page — `null` on an empty page. |
| `hasNext` / `hasPrevious` | boolean | Whether a page exists in that direction. |

`links.first` always exists; `links.last` is `null` exactly when `total` is; `previous` and `next` follow the flags.

---

## What a client can rely on

- **Every key is always present.** A missing key is never a signal; `null` is. A client can destructure the envelope without defaults.
- **The links are complete URLs** — the origin the client reached the app at, the forwarded prefix behind a proxy, and the request's own filters and size, with the page parameter written over them. Follow them as they are.
- **`meta` says what the page knows.** A route that does not ask for a total sends `total: null` and `lastPage: null` rather than a guess, and a client renders "page 3" instead of "page 3 of ?".
- **The rows are whatever the route shaped.** A resource's `page()` (`UserResource.page(page)`) or a `through()` mapper shapes the rows on the server; the envelope around them does not change.

What a client should **not** do is build a page URL: the parameter names may be renamed per route, the size ceiling is the server's, and a cursor is bound to one query. `links` carry everything a walk needs.

---

## A Vue 3 composable

A composable that follows links and reads `meta`, over plain `fetch`. Illustrative — it is not a Voltis API, and it sends `Accept: application/json` so the framework's errors come back as JSON too:

```typescript
// composables/usePagination.ts
// Illustrative — a Vue 3 composable over the keyset envelope
import { ref } from 'vue';

type KeysetEnvelope<Row> = {
    data: Row[];
    meta: { size: number; count: number; hasNext: boolean; hasPrevious: boolean; nextCursor: string | null; previousCursor: string | null };
    links: { next: string | null; previous: string | null };
};

export function usePagination<Row>(firstPageUrl: string)
{
    const rows = ref<Row[]>([]);
    const links = ref<KeysetEnvelope<Row>['links']>({ next: null, previous: null });
    const error = ref<string | null>(null);

    async function load(url: string): Promise<void>
    {
        const response = await fetch(url, { headers: { Accept: 'application/json' } });
        const body = await response.json();

        if (response.ok === false)
        {
            // 422 → { code: "validation_failed", message, errors }; 400 → { code: "invalid_cursor", message }.
            error.value = body.code === 'invalid_cursor' ? 'This list has moved on — reloading the first page.' : body.message;
            if (body.code === 'invalid_cursor') await load(firstPageUrl);
            return;
        }

        const envelope = body as KeysetEnvelope<Row>;
        rows.value = envelope.data;
        links.value = envelope.links;
        error.value = null;
    }

    return {
        rows,
        error,
        hasNext: () => links.value.next !== null,
        hasPrevious: () => links.value.previous !== null,
        first: () => load(firstPageUrl),
        next: () => links.value.next === null ? Promise.resolve() : load(links.value.next),
        previous: () => links.value.previous === null ? Promise.resolve() : load(links.value.previous),
    };
}
```

For numbered pages the same shape reads `meta.page`, `meta.lastPage` and `links.first` / `links.last`, and a page control iterates `meta.lastPage` on the client — or the server hands the window over with `urlRange()` (see [Page objects](./page-objects.md#linkedpage-and-linkedoffsetpage)).

---

## The errors a client sees

The failures that are the client's to act on, each JSON when the client accepts JSON:

```json
{ "code": "validation_failed", "message": "422 The given data was invalid.", "errors": { "size": ["Must be between 1 and 100."] } }
```

```json
{ "code": "invalid_cursor", "message": "400 The pagination cursor is invalid. Request the first page again." }
```

A `422` is a request the client can correct — a size past the ceiling, a page number below `1`, a value that is not a number. A `400` is a cursor that cannot be used any more — edited, expired with a rotated key, or from another query — and the only move is to start from the first page again; the message never says which. The full contract, including how a cursor sent in the wrong direction is reported, is on [Paginating requests — What the request is refused for](./paginating-requests.md#what-the-request-is-refused-for).

---

## Related

- [Paginating requests](./paginating-requests.md) — the request contract behind the envelope: parameters, per-call options, and the `422` / `400` translation.
- [Page objects](./page-objects.md) — the classes that serialise to these shapes, and the facts they derive.
- [Resources](../core-concepts/http/resources.md) — `page()`, which shapes a page's rows and leaves this envelope as it is.
- [Links and URLs](./links-and-urls.md) — how the `links` are built, and what a route can add to them.
- [Content negotiation](../core-concepts/http/content-negotiation.md#wantsjson-the-json-or-html-decision) — why the client's `Accept` header decides whether an error is JSON or an HTML page.
- [Exception handling — JSON response envelope](../core-concepts/exception-handling.md#json-response-envelope) — the shape of every framework-rendered error.

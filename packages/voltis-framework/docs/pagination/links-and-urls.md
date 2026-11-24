# Links and URLs

Every link a page carries is built from the **current request** — the URL the client reached the page at — with the page parameters written over its query. A client following `links.next` gets the same route, the same origin and forwarded prefix, the same filters and size, and the next page. This page covers how a link is formed, the `links` options a route can add, and the numbered page's `url(n)` / `urlRange()`.

---

## How a link is built

A link starts from `request.url.fullWithQuery()` — the proxy-aware absolute URL of the request with parameters merged over its existing query — and writes the page parameters over it:

- **The origin is the one the client used.** Behind a trusted proxy the forwarded scheme, host and port form the origin, and a trusted `X-Forwarded-Prefix` is the base path — so a link matches how the client reached the page, not how the app sees itself internally. A forwarded header from an untrusted peer is ignored. See [Trusted proxies — The public base path](../core-concepts/http/trusted-proxies.md#the-public-base-path-x-forwarded-prefix).
- **The host is validated only when you configure `http.trustedHosts`.** Without the allowlist (the template default) the host in every link is whatever the client or proxy asserted in `Host` / `X-Forwarded-Host`, and a paginated response is an absolute-URL body that caches downstream: a cache that does not vary on `Host` can be seeded with links to a host you do not own. Set `http.trustedHosts` (`TRUSTED_HOSTS`) to your public host(s) before exposing `links` through a shared cache; the host firewall then rejects a spoofed host with `400` before any link is built. See [Trusted hosts](../core-concepts/http/trusted-hosts.md).
- **The request's query is carried.** `?status=active&size=20` becomes `?status=active&size=20&after=…`: filters survive from page to page, in their order, and a request that named no size yields links that name none — the default applies again.
- **A page parameter is written once, at the end of the query.** An existing `?page=2` is removed and the link's `page=3` appended, never duplicated — so `?page=1&sort=name` becomes `?sort=name&page=2`. The same goes for every `links.query` key: the keys the link writes move to the end, and only the other keys keep their order.
- **A keyset link drops the cursor of the opposite direction.** The next link writes `after` and removes any `before` the client arrived by, and the previous link the mirror — a page is walked in one direction, so the cursor a client came in on never leaks into the link that leaves.
- **Values are percent-encoded** as a query string is: a cursor, a filter value with `&` or a space, an emoji — all round-trip.

The request-independent [`UrlGenerator`](../core-concepts/url-generation.md), built on `app.url`, plays no part here on purpose: a pagination link must match the request it answers, and a client behind a different host or prefix than `app.url` names would otherwise be sent somewhere it did not come from.

```
GET https://api.example.com/v1/users?status=active&size=20
  →  links.next      https://api.example.com/v1/users?status=active&size=20&after=<cursor>
GET https://api.example.com/v1/users?status=active&size=20&after=<cursor>
  →  links.previous  https://api.example.com/v1/users?status=active&size=20&before=<cursor>
GET https://api.example.com/v1/users?size=20&page=3
  →  links.first     https://api.example.com/v1/users?size=20&page=1
     links.last      https://api.example.com/v1/users?size=20&page=8
```

---

## The `links` options

Both request forms take a `links` option — `PageLinkOptions` — that shapes every link the page carries. Each is judged once, at the call, and refused with `PaginationOptionError` naming the option:

| Option | Type | What it does | Refused when |
|---|---|---|---|
| `query` | `Record<string, string>` | Extra query values written into every link — over the request's own value for the same key, beneath the page parameters. | It is not a plain object; a key names one of that form's page parameters — `size`, `after`, `before` for `paginate`, `page`, `size` for `paginateByOffset`, or their renames; a value is not a string; a key is empty. |
| `fragment` | `string` | Appended after `#` — `results` becomes `#results`. | It contains `#`, whitespace or a control character; it is empty. |
| `path` | `string` | A same-origin path that replaces the request's own in every link; the forwarded base path stays in front of it. | It is not path-absolute — `//evil.example`, `evil.example`, `https://…`, a backslash-led reference; it carries a query, a fragment, a backslash, whitespace or a control character; it carries a `.` or `..` segment, percent-encoded forms included (`/v2/../admin`, `/%2e%2e/admin`); it is empty. |

```typescript
// Illustrative — assumes a `users` table declared with table()
import { db } from 'voltis/database';

const page = await db().from(users)
    .orderBy(users.createdAt.desc())
    .paginate(context.request, {
        size: 20,
        links: { query: { view: 'compact' }, fragment: 'results', path: '/v2/users' },
    });
// links.next → https://app.example.com/v2/users?size=20&view=compact&after=<cursor>#results
//              (the request's own ?size=20 keeps its place; the keys the link writes are appended after it)
```

What the options cannot do, by design: a `links.query` key can never pin a page parameter — the page parameters are written *after* the extras, and naming one is refused outright, so no option silently changes what the next page returns. And a `links.path` is judged, never coerced: the same-origin guard that protects every generated URL (it collapses a protocol-relative `//host` to a same-origin path) is applied as a *test* here, so a path that would have been rewritten is refused instead of linking somewhere the route did not name. Dot segments are refused for the same reason — the URL parser resolves `/v2/../admin` to `/admin`, which behind a forwarded base path would climb out of the mount the proxy put the app under — so a path is written as the resolved path it names.

---

## `url(n)` and `urlRange()`

A `LinkedOffsetPage` names the URL of any page from the same request, for a page control or a window of them:

```typescript
// Illustrative — `page` is a LinkedOffsetPage from paginateByOffset(context.request, …)
page.url(1);                  // → "https://app.example.com/users?size=20&page=1"
page.url(page.page + 1);      // → the same URL as page.links.next
page.urlRange(2, 6);          // → [{ page: 2, url }, { page: 3, url }, …, { page: 6, url }]
```

- `url(page)` takes a positive whole number and is never clamped: `url(99)` is a URL whatever `lastPage` says. The server judges a page number when it is asked for — a page past the end simply comes back empty.
- `urlRange(start, end)` is inclusive on both ends, in order, with `start` at most `end`; each entry is `{ page, url }`.
- `urlRange()` builds at most **`maxLinkWindow`** pages — the setting in `config/pagination.ts` (the shipped file says `100`), or the call's own `maxLinkWindow` option. A wider window is a `PaginationOptionError` naming `end`, quoting the window, its width and the ceiling; nothing is trimmed, so a page control never quietly renders fewer pages than it asked for.
- Anything else — `0`, a fraction, `NaN`, a string, `start` above `end` — is a `PaginationOptionError` naming `page`, `start` or `end`.

Why the window is bounded: `lastPage` is not the route's to choose. It grows with the table and shrinks with the `?size=` the client sends, so a route written as `page.urlRange(1, page.lastPage)` builds a URL for every page of the set — a million-row table at `?size=1` is a million absolute URLs per request. The ceiling turns that into a loud refusal at the call. A page control wants a window *around* the current page, not the whole set:

```typescript
// Illustrative — a window of up to seven pages around the current one, clamped to the set
const start = Math.max(1, page.page - 3);
const end = Math.min(page.lastPage ?? page.page, start + 6);

page.urlRange(start, end);   // never wider than 7 pages, however large the table
```

The width there is the developer's, so a client can only ever narrow it. When a route genuinely wants every page — an export index, a sitemap — say so where it can be seen: `paginateByOffset(context.request, { maxLinkWindow: null })` lifts the ceiling for that page alone, and a number there sets a different ceiling for it. The setting is never `null`: an app-wide opt-out would remove the guard from every route at once.

TODO: A rendered page control — a window around the current page with "…" elision, `rel` and `aria-current` — is not yet implemented. Until it is, a [view](../views/index.md) or a Vue page draws one from `urlRange()`, under the same ceiling.

---

## Renamed parameters

Links are written with the names a page is read from, so a rename reaches both ends at once: a page read with `parameters: { after: 'cursor', before: 'backCursor' }` writes `?cursor=…` and `?backCursor=…`, and the default names, if present in the request, are ordinary query keys carried like any other. See [Paginating requests — Two paginators on one page](./paginating-requests.md#two-paginators-on-one-page).

---

## Related

- [Paginating requests](./paginating-requests.md) — the request forms that build these links, and the per-call `links` and `maxLinkWindow` options beside the others.
- [Configuration](./configuration.md) — `maxLinkWindow` in `config/pagination.ts`, and what is validated at boot.
- [The JSON envelope](./json-envelope.md) — where the links appear on the wire, and what a client may rely on.
- [Page objects](./page-objects.md) — `LinkedPage` / `LinkedOffsetPage`, and how a linked page keeps its request out of its enumerable surface.
- [The request URL](../core-concepts/http/url.md) — `request.url`, `fullWithQuery()`, and the proxy-aware origin every link starts from.
- [Trusted proxies and forwarded headers](../core-concepts/http/trusted-proxies.md) — the trust model behind the forwarded origin and base path.
- [URL generation](../core-concepts/url-generation.md) — the `app.url`-based generator, and why pagination links do not use it.

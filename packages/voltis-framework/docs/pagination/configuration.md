# Configuration

The Pagination module reads one file — **`config/pagination.ts`** — for its settings: how keyset cursors are protected on their way through the client, the page size a request gets when it names none, the most a request may ask for, and the widest window of page links one call builds. Every value is validated **loudly at boot**: a missing file fails with `PaginationConfigMissingError`, a value outside its domain with `PaginationConfigInvalidError` naming the key — never later as a page size nobody chose.

---

## The config file

A fresh `create-voltis` app ships this `config/pagination.ts` — the annotated form below is the file itself:

```typescript
// config/pagination.ts
import type { PaginationConfigShape } from 'voltis/pagination';

export const paginationConfig: PaginationConfigShape = {
    /**
     * How paginate() cursors are protected on their way through the client.
     * 'encrypted' (default) hides and binds the ordering values a cursor
     * carries; 'signed' keeps them readable but tamper-evident; 'plain' is
     * inspectable and unverified. paginate({ cursor }) overrides per call.
     */
    cursor: 'encrypted',            // 'encrypted' | 'signed' | 'plain'

    // Rows per page when a request names no ?size=. paginate(request, { defaultSize }) overrides per call.
    defaultSize: 20,

    // The most a request may ask for in ?size= — a larger value is refused with a 422.
    // Must be at least defaultSize. paginate(request, { maxSize }) overrides per call.
    maxSize: 100,

    // The widest window of page links urlRange() builds in one call, in pages — a wider
    // window is refused. paginateByOffset(request, { maxLinkWindow }) overrides per call;
    // null there lifts the ceiling for that page.
    maxLinkWindow: 100,
};
```

There are no environment variables behind it: these values are application decisions, not deployment ones, so the file states them directly.

| Key | Type | Meaning |
|---|---|---|
| `cursor` | `'encrypted' \| 'signed' \| 'plain'` | The default `CursorProtection` for every keyset cursor the query builder mints. What each mode lets a client do with a cursor is on [Query builder — Cursors](../database/query-builder/pagination.md#cursors). Overridable per call with `paginate({ cursor })` or `paginate(request, { cursor })`. |
| `defaultSize` | `number` | Rows per page when a request names no `?size=`. A positive whole number no greater than `maxSize`. The per-call `defaultSize` option overrides it. |
| `maxSize` | `number` | The most a request may ask for in `?size=`, inclusive — a larger value is the ordinary `422`. A positive whole number at least `defaultSize`. The per-call `maxSize` option overrides it. |
| `maxLinkWindow` | `number` | The widest window of page links a `LinkedOffsetPage`'s `urlRange(start, end)` builds in one call, inclusive, in pages — a wider window is refused with `PaginationOptionError` naming `end`, never trimmed. A positive whole number, independent of the sizes. The per-call `maxLinkWindow` option on `paginateByOffset(request, …)` overrides it, and `null` there lifts it for that page. Why it exists is on [Links and URLs — `url(n)` and `urlRange()`](./links-and-urls.md#urln-and-urlrange). |

The options forms of the terminals take their `size` explicitly and ignore `defaultSize` / `maxSize`; only the request forms and the request reader consult them. `maxLinkWindow` likewise reaches only the pages the request forms build — an options-form `OffsetPage` carries no links to window.

---

## What gets validated at boot

`PaginationFrameworkModule` reads the tree in its `register()` hook — before the Database module's, which reads the same validated tree for the cursor protection its codecs use — and checks:

1. **Every key is present** — `pagination.cursor`, `pagination.defaultSize`, `pagination.maxSize`, `pagination.maxLinkWindow`. The first absent one fails the boot with `PaginationConfigMissingError`, which names the key, the file to add and the template to copy it from.
2. **The `pagination` block is a plain object.** An array, `null` or a scalar in its place fails with `PaginationConfigInvalidError` on `pagination` ("it must be a plain object.").
3. **`cursor` is one of the protections.** Anything else — a typo, another casing — fails with `PaginationConfigInvalidError` on `pagination.cursor`.
4. **`defaultSize`, `maxSize` and `maxLinkWindow` are positive whole numbers** — `Number.isSafeInteger` and above zero. A fraction, a numeric string, `0`, `Infinity` each fail naming the key.
5. **`defaultSize` is at most `maxSize`.** A default above the ceiling would be refused on every request that named no size; it fails at boot on `pagination.defaultSize`, naming both numbers. `maxLinkWindow` stands alone — nothing relates it to the sizes.

```
Pagination config value 'pagination.defaultSize' is invalid: received 50, which exceeds pagination.maxSize (20) — a request naming no size would be refused by the ceiling meant for oversized requests. Fix it in your app's 'config/pagination.ts' and reboot.
```

The file is required in every environment — deploy it beside the rest of `config/`. See [Config and env in production — Missing config files](../deployment/config-and-env-in-production.md#missing-config-files).

---

## The shipped file

The `create-voltis` template and the example app carry the same `config/pagination.ts`, byte for byte; a new app starts from the template above and changes what it needs. The framework registers no fallback for any key — a stand-in page size or cursor protection would let an app boot on values nobody chose.

---

## Reading the settings

The validated values are one injectable service, `PaginationSettings` (exported from `voltis/pagination`), with `cursor`, `defaultSize`, `maxSize` and `maxLinkWindow` as readonly fields. Constructor-inject it wherever a class needs the app's page-size policy without a request in hand:

```typescript
// modules/Reports/Application/Services/ReportExporter.ts
// Illustrative — a service that sizes its own batches by the app's page-size policy
import { PaginationSettings } from 'voltis/pagination';

export class ReportExporter
{
    public constructor(private readonly pagination: PaginationSettings)
    {
    }

    public batchSize(): number
    {
        return this.pagination.maxSize;
    }
}
```

The request reader (`PaginationRequestReader`, also injectable) is built over the same settings — see [Paginating requests — Reading a request yourself](./paginating-requests.md#reading-a-request-yourself).

---

## In production

The `'encrypted'` and `'signed'` protections seal every cursor under the app's `APP_KEY`, so a key rotation that drops the previous key invalidates every cursor a client still holds — each is refused as a `400` and the client starts from the first page again. Rotate with the previous key in `APP_PREVIOUS_KEYS`. See [Key rotation — What rotation affects across the framework](../encryption/key-rotation.md#what-rotation-affects-across-the-framework) and the [deployment checklist](../deployment/config-and-env-in-production.md#deployment-checklist).

`maxSize` is a ceiling on one request's work, not a rate limit: choose it for the largest page a legitimate client needs, and let `defaultSize` be what an unadorned request should get.

`maxLinkWindow` is the same kind of ceiling for `urlRange()`: a page's `lastPage` grows with the table and shrinks with the `?size=` the client sends, so a route that windows the whole set — `page.urlRange(1, page.lastPage)` — would build a URL per page of a million-row table. The shipped `100` is far wider than any page control shows; keep it there and narrow the window at the call, and lift it with `maxLinkWindow: null` only on a route that has decided it wants every page.

Every link a page carries is an absolute URL built from the request's host, which is validated only when `http.trustedHosts` is configured — set it before serving paginated responses through a shared cache. See [Links and URLs — How a link is built](./links-and-urls.md#how-a-link-is-built).

---

## Related

- [Paginating requests](./paginating-requests.md) — where `defaultSize`, `maxSize` and `maxLinkWindow` apply, and the per-call options that override them.
- [Links and URLs — `url(n)` and `urlRange()`](./links-and-urls.md#urln-and-urlrange) — the window `maxLinkWindow` bounds, and the per-call opt-out.
- [Errors](./errors.md) — `PaginationConfigMissingError` and `PaginationConfigInvalidError`, with their codes and messages.
- [Query builder — Cursors](../database/query-builder/pagination.md#cursors) — what each `cursor` protection means for a client, and the per-call override.
- [Config and env in production](../deployment/config-and-env-in-production.md) — every config file is required; the fail-loud table and the `APP_KEY` checklist items.
- [Configuration overview](../config/index.md) — how `config/*.ts` files are loaded and read.

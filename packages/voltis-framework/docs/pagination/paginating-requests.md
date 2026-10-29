# Paginating requests

The query builder's two pagination terminals each take a request in place of an options bag. `paginate(context.request, options?)` reads how the client asked — the size and the `after` or `before` cursor — and resolves to a `LinkedPage`; `paginateByOffset(context.request, options?)` reads the page number and size and resolves to a `LinkedOffsetPage`. Both validate the request the framework's way, run the same walk the options forms run, and hand back a page that carries the links to the pages around it.

This page owns the request forms' contract: which parameters are read, the per-call options, what a request is refused for and how, what passes through to the walk, and how to read a request yourself. The walk — ordering into a keyset, cursor protection, the offset window — is the [query builder's pagination page](../database/query-builder/pagination.md).

The examples assume a `users` table declared with `table()` — see [Declaring tables](../database/schema/declaring-tables.md#declaring-a-table).

---

## The two forms

```typescript
// Illustrative — assumes a `users` table declared with table(), and the router resolved in a module's boot()
import { db } from 'voltis/database';

router.get('/users', async (context) =>
{
    // Keyset: reads ?size=, ?after=, ?before= — resolves to a LinkedPage.
    const page = await db().from(users)
        .orderBy(users.createdAt.desc())
        .paginate(context.request, { defaultSize: 20 });

    return context.response.json(page);
});

router.get('/users/numbered', async (context) =>
{
    // Numbered: reads ?page=, ?size= — resolves to a LinkedOffsetPage.
    const page = await db().from(users)
        .orderBy(users.email.asc())
        .paginateByOffset(context.request, { defaultSize: 20, withTotal: true });

    return context.response.json(page);
});
```

The request forms and the options forms are the same terminals: whichever you pass first decides the form, the walk underneath is identical, and a `LinkedPage` *is* a `Page` (a `LinkedOffsetPage` an `OffsetPage`), so anything written against the plain classes takes the linked ones. Reach for the options form where there is no request — a console command, a job, a service called from several places — and the request form at the HTTP boundary.

---

## What the request decides

These are the query parameters the reader takes. Their defaults come from [`config/pagination.ts`](./configuration.md) and the per-call options below.

| Parameter | Read by | Meaning | When absent |
|---|---|---|---|
| `size` | both forms | Rows per page — a whole number from `1` to the ceiling, inclusive. | The per-call `defaultSize`, else the `defaultSize` setting. |
| `page` | `paginateByOffset` | The 1-based page number. Its ceiling follows the size, so the window's end — `page × size` — is always a safe integer. | `1` |
| `after` | `paginate` | A page's `nextCursor`, to walk forward from. | No cursor: the first page. |
| `before` | `paginate` | A page's `previousCursor`, to walk backward from. At most one of `after` / `before`. | No cursor. |

The rules the reader keeps, uniformly:

- **Empty means absent.** A parameter that is present but empty — `?size=` — is read as if it were not there, exactly as [`request.query.filled()`](../core-concepts/http/request.md#has-vs-filled-vs-get) judges it, and the validator is never consulted for it. A bracketed key (`?size[]=2`) is not the parameter either.
- **Only the first value of a repeated key is read.** `?size=2&size=999` is a page of two.
- **Numbers are coerced the way every typed query accessor coerces them.** The reader hands the raw string to [`request.query.as()`](../core-concepts/http/request.md#typed-query-input-asynchronous) with the framework's own number rules, and adds no parser of its own — so `?size=0x10`, `?size=1e1`, `?size=+5` and a padded `?size=%205%20` are the numbers they parse to, and `?size=abc` is a `422`. See [String coercion — Numbers](../core-concepts/http/request.md#numbers).

Cursors are read raw and handed to the walk as they are. Whether a cursor is *valid* is the codec's question, never the reader's — the reader never inspects a token beyond its presence.

---

## Per-call options

Every option is the developer's, judged at the call and refused with `PaginationOptionError` naming it — a bad option is never a client error, so it never renders as a `4xx`.

### `paginate(request, options?)` — `RequestPaginateOptions`

| Option | Type | Meaning |
|---|---|---|
| `defaultSize?` | `number` | Rows per page when the request names no size — a default the request's own `?size=` beats, never a fixed page size; the `defaultSize` setting when omitted. A positive whole number no greater than `maxSize`. (The options form's `size` is the page size, full stop; the request form has no `size` option.) |
| `maxSize?` | `number` | The most a request may ask for in `?size=`, inclusive — the `maxSize` setting when omitted. A larger request is a `422`. |
| `parameters?` | `{ size?, after?, before? }` | The query parameter names to read, and to write links with — for two paginators on one page. See [Two paginators on one page](#two-paginators-on-one-page). |
| `links?` | `PageLinkOptions` | Extra query values, a fragment, or a same-origin path for every link. See [Links and URLs](./links-and-urls.md#the-links-options). |
| `cursor?` | `CursorProtection` | How this page's cursors are protected — the `cursor` setting when omitted. Passes straight through to the walk; see [Cursors — Protection](../database/query-builder/pagination.md#protection). |
| `scope?` | `string` | The application's binding beyond the query — a tenant id, a user id. Passes straight through; see [Cursors — `scope`](../database/query-builder/pagination.md#scope--binding-a-cursor-beyond-the-query). |

### `paginateByOffset(request, options?)` — `OffsetPageRequestOptions`

| Option | Type | Meaning |
|---|---|---|
| `defaultSize?` | `number` | As above. |
| `maxSize?` | `number` | As above. |
| `withTotal?` | `boolean` | Run the query's own `count()` for `meta.total` and `meta.lastPage` — a second statement, run only because it was asked for. Omitted ≡ `false`. |
| `maxLinkWindow?` | `number \| null` | The widest window of page links this page's `urlRange()` builds, inclusive, in pages — the `maxLinkWindow` setting when omitted. A positive whole number, or `null` to lift the ceiling for this page. See [Links and URLs — `url(n)` and `urlRange()`](./links-and-urls.md#urln-and-urlrange). |
| `parameters?` | `{ page?, size? }` | The query parameter names to read and to link with. |
| `links?` | `PageLinkOptions` | As above. |

Refusals worth knowing, each a `PaginationOptionError` at the call:

- **A `withTotal` that is not a boolean** — `'yes'`, `1`, `null` — is refused naming `withTotal` rather than read as truthy.
- **A `maxLinkWindow` that is neither a positive whole number nor `null`** — `0`, `1.5`, `'10'` — is refused naming `maxLinkWindow`. Only `null` lifts the ceiling; absence keeps the setting.
- **A `links.query` that is not a plain object**, or a `links` option outside its domain — see [Links and URLs — The `links` options](./links-and-urls.md#the-links-options).
- **A `defaultSize` above `maxSize`** — `{ defaultSize: 200 }` under a ceiling of `100` — is refused naming `defaultSize`: a default the ceiling would reject on every request is a contradiction, not a setting.
- **A `maxSize` alone, below the configured default** — `{ maxSize: 10 }` while `defaultSize` is `20` — is refused naming `maxSize`, with the fix in the message: pass a `defaultSize` of at most `10` as well. Nothing is clamped silently.

---

## What the request is refused for

The reader judges the request in a fixed order, and every refusal fires **before the walk exists**: no statement runs, no cursor is decoded.

### A bad number is a `422`

A filled `size` or `page` outside its domain is the ordinary `ValidationException`, rendered by the default exception handler as `422 Unprocessable Entity` with the code `validation_failed` and the rule messages under `errors`, keyed by the parameter name — the same shape every validated request produces. See [Exception handling — ValidationException](../core-concepts/exception-handling.md#validationexception--errors-payload).

| Request | `errors` |
|---|---|
| `?size=0`, `?size=101` (ceiling `100`) | `{ "size": ["Must be between 1 and 100."] }` |
| `?size=1e21` | `{ "size": ["Must be an integer between -9007199254740991 and 9007199254740991.", "Must be between 1 and 100."] }` |
| `?size=1.5` | `{ "size": ["Must be an integer."] }` |
| `?size=abc`, `?size=NaN` | `{ "size": ["The size field must be a number."] }` |
| `?page=0`, `?page=-1` | `{ "page": ["Must be between 1 and 450359962737049."] }` — the ceiling at a size of `20` |

Rules accumulate: `?size=Infinity` earns both `Must be an integer.` and the range message, and `?size=1e21`, an integer past the safe range, earns both the safe-range message and the range message, as `?page=1e21` does on `page` ([Rules — `NumberField`](../validation/rules.md#numberfield)). A renamed parameter is humanised in its message — `?pageSize=abc` reads `The page size field must be a number.`

Both cursors at once is a `422` too, keyed on the `before` parameter:

```json
{ "code": "validation_failed", "message": "422 The given data was invalid.",
  "errors": { "before": ["The before field cannot be combined with the after field: a page is walked in one direction."] } }
```

### A refused cursor is a `400`

A cursor the walk refuses — one that could not be decoded, was minted for another query, ordering or `scope`, was tampered with, or has expired with a rotated key — is translated to `InvalidCursorException`: an `HttpException` rendered as `400 Bad Request` with the code `invalid_cursor` and one fixed message:

```json
{ "code": "invalid_cursor", "message": "400 The pagination cursor is invalid. Request the first page again." }
```

The message says what to do and nothing about why, and no layer records which check refused the token: the exception's `cause` is the codec's own `InvalidCursorError`, whose message is equally fixed and which carries no cause of its own. Nothing is logged for it by default — a 4xx is a client mistake — so a refusal reaches your logs only through a handler you register. A cursor the codec *accepted* but which was sent in the wrong direction — a `nextCursor` under `?before=` — is the same class with a message that names the request's own parameters, which is safe to say, since the token was genuine:

```json
{ "code": "invalid_cursor", "message": "400 The cursor in 'before' was issued as a next cursor: send it as 'after'." }
```

Nothing needs wiring: the framework's default handler renders every `HttpException`. Render it differently — a custom body, a redirect to the first page — by registering a handler for the class, exactly as for any `HttpException`; see [Global exception handlers](../core-concepts/exception-handling.md#global-exception-handlers) and [Errors — `InvalidCursorException`](./errors.md#invalidcursorexception).

### The body is negotiated

Framework-rendered errors are JSON when the client asks for JSON — an `Accept` header ranking `application/json`, or an `X-Requested-With: XMLHttpRequest` header — and an HTML error page otherwise. A bare `fetch()` sends `Accept: */*` and gets the HTML page; a single-page app sends `Accept: application/json`. See [Content negotiation — `wantsJson()`](../core-concepts/http/content-negotiation.md#wantsjson-the-json-or-html-decision). A page a route writes itself with `response.json(page)` is unaffected.

### What is the caller's, unchanged

Everything else the walk throws passes through untouched: a shape the keyset cannot walk (`QueryBuildError` — a nullable ordering, a `distinct`), a `cursor` option outside its vocabulary, a driver failure. The order the walk keeps holds here too — the request is judged, then the walk's shape, and only then is a token decoded — so a `400` always means the cursor itself was the problem.

---

## Two paginators on one page

Rename the parameters when two paged lists share one URL. The names given are the names read *and* the names every link is written with, so a rename reaches both ends at once:

```typescript
// Illustrative — assumes `users` and `teams` tables declared with table()
import { db } from 'voltis/database';

router.get('/dashboard', async (context) =>
{
    const members = await db().from(users)
        .orderBy(users.createdAt.desc())
        .paginate(context.request, { defaultSize: 10, parameters: { size: 'memberSize', after: 'membersAfter', before: 'membersBefore' } });

    const groups = await db().from(teams)
        .orderBy(teams.name.asc())
        .paginateByOffset(context.request, { defaultSize: 10, parameters: { page: 'teamPage', size: 'teamSize' } });

    return context.response.json({ members, groups });
});
```

Each name must be a non-empty string, distinct from the others, and never `__proto__`, `constructor` or `prototype`; a collision is refused naming the option that caused it.

---

## A controller

The request form fits a controller action as it fits a route closure — read, run, write. A [resource](../core-concepts/http/resources.md) shapes each row of the page:

```typescript
// modules/Accounts/Interface/Resources/UserResource.ts
import type { InferRow } from 'voltis/database';
import { Resource } from 'voltis/http';
import type { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export class UserResource extends Resource<InferRow<typeof users>>
{
    public toJson(user: InferRow<typeof users>)
    {
        return { id: user.id, email: user.email, plan: user.plan, joinedAt: user.createdAt };
    }
}
```

```typescript
// modules/Accounts/Interface/Controllers/UserController.ts
import { db } from 'voltis/database';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';
import { UserResource } from '@modules/Accounts/Interface/Resources/UserResource';

export class UserControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        const page = await db().from(users)
            .where(users.plan.eq('pro'))
            .orderBy(users.createdAt.desc())
            .paginate(context.request, { defaultSize: 25, maxSize: 100 });

        return context.response.json(UserResource.page(page));
    }
}

export const UserController = bindController(UserControllerDefinition);
```

`UserResource.page(page)` maps the rows through the page's own `through()` on their way out, and keeps the meta and links exactly as the paginator built them — see [Resources](../core-concepts/http/resources.md) and [Page objects — `through()`](./page-objects.md#throughmapper).

---

## Signed URLs and pagination

A signed URL is verified over its whole query, so a client walking pages of a signed listing changes the query the signature covers. Exclude the page parameters from the check with the URL generator's `hasValidSignatureWhileIgnoring()`:

```typescript
// Illustrative — assumes a `users` table declared with table()
import type { Context, HttpResponse } from 'voltis/http';
import { Controller, InvalidSignatureException, UrlGenerator } from 'voltis/http';
import { db } from 'voltis/database';

export class ExportController extends Controller
{
    public constructor(private readonly urls: UrlGenerator)
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        if (this.urls.hasValidSignatureWhileIgnoring(context.request, ['page', 'size']) === false)
        {
            // The same 403 the `signed` middleware raises for a bad or expired signature.
            throw new InvalidSignatureException();
        }

        const page = await db().from(users).orderBy(users.id.asc()).paginateByOffset(context.request, { defaultSize: 100 });

        return context.response.json(page);
    }
}
```

See [Signed URLs — Verifying manually](../core-concepts/signed-urls.md#verifying-manually).

---

## Reading a request yourself

The reader behind both forms is a class of its own, `PaginationRequestReader`, built from the app's `PaginationSettings` and registered on the container (the query builder holds an instance of the same class over the same settings, so the two behave identically). Reach for it when the rows come from somewhere other than the query builder — another data source, an in-memory list, a page you assemble by hand — and you still want the request contract and the links:

```typescript
// modules/Reports/Interface/Controllers/ReportController.ts
// Illustrative — assumes a ReportSource that pages its own rows by size and cursor
import type { Context, HttpResponse } from 'voltis/http';
import { Controller } from 'voltis/http';
import { Page, PaginationRequestReader } from 'voltis/pagination';

export class ReportController extends Controller
{
    public constructor(private readonly reader: PaginationRequestReader, private readonly reports: ReportSource)
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const pageRequest = await this.reader.readKeyset(context.request, { defaultSize: 50 });
        const rows = await this.reports.pageOf(pageRequest.size, pageRequest.after, pageRequest.before);

        const page = new Page({
            items: rows.items,
            size: pageRequest.size,
            nextCursor: rows.nextCursor,
            previousCursor: rows.previousCursor,
        });

        return context.response.json(pageRequest.withLinks(page));
    }
}
```

`readKeyset()` and `readOffset()` return a `KeysetPageRequest` / `OffsetPageRequest` (both type-only exports from `voltis/pagination`; the reader is the only thing that builds them): the resolved `size`, `after` and `before` (or `page`, `size` and `withTotal`), the parameter names in force, and `withLinks(page)`, which links a page you built the same way the builder's own pages are linked. The reader throws the same `422`s and refuses the same options as the request forms do. `PaginationRequestReader.isHttpRequest(candidate)` is the structural guard the builder itself uses to tell a request from an options bag.

---

## Related

- [The JSON envelope](./json-envelope.md) — exactly what `response.json(page)` writes for each form, for the client that consumes it.
- [Links and URLs](./links-and-urls.md) — how the links are built from the request, the `links` options, and `url(n)` / `urlRange()`.
- [Page objects](./page-objects.md) — the classes the request forms resolve to, their facts, and `through()`.
- [Resources](../core-concepts/http/resources.md) — `UserResource.page(page)`, the resource's way to shape a page and keep its envelope.
- [Configuration](./configuration.md) — `defaultSize`, `maxSize`, `maxLinkWindow` and `cursor` in `config/pagination.ts`.
- [Errors](./errors.md) — `InvalidCursorException`, the `422` shape, and the `PaginationOptionError` refusals.
- [Query builder — Pagination](../database/query-builder/pagination.md) — the walk under both forms, and the options form's own refusals.
- [Request](../core-concepts/http/request.md) — `request.query`'s accessors, `filled()`, and the typed coercion the reader relies on.

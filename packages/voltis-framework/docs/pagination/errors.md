# Errors

Every error the Pagination module throws extends **`PaginationError`**, a module-level base that extends `Error` directly: each is a library or mechanism failure — a config value outside its domain, a page built from fields that cannot form one, an option at a call site outside its domain — never a business or application concern. Every subclass carries a stable, kebab-case `code`, a `displayName` that survives minification, and a `{ cause }` option.

One exception stands outside the family on purpose: `InvalidCursorException` is an `HttpException`, the one pagination failure a client is meant to see.

---

## The family

### `PaginationConfigMissingError`

| | |
|---|---|
| `code` | `"pagination-config-missing"` |
| Fields | `missingKey: string` |
| Fires when | A required `pagination.*` key is absent from the config tree at boot — an absent `config/pagination.ts`, or a key removed from it. Thrown by `PaginationFrameworkModule.register()`, so the boot stops before the Database module reads the `pagination.*` tree for its cursor codecs. |

```
Required Pagination config key 'pagination.cursor' is not set. The Pagination module needs a 'config/pagination.ts' file in your app, exporting the cursor protection and the page-size default and ceiling. A new app made with 'bun create voltis' has a complete 'config/pagination.ts', as does the starter in the Voltis repository: https://github.com/PointOneLabs/Voltis-Framework/blob/voltis@<version>/packages/create-voltis/template/config/pagination.ts. Copy the missing setting from it, or the whole file if your app has none, then start the app again.
```

**Resolution:** add (or restore) `config/pagination.ts` with every key. The framework registers no fallback for them.

### `PaginationConfigInvalidError`

| | |
|---|---|
| `code` | `"pagination-config-invalid"` |
| Fields | `configKeyPath: string` |
| Fires when | A `pagination.*` value is present but outside its domain: a cursor protection outside the vocabulary, a size or a `maxLinkWindow` that is not a positive whole number, a `defaultSize` above `maxSize`. |

```
Pagination config value 'pagination.cursor' is invalid: received 'sealed' — use "encrypted", "signed" or "plain". Fix it in your app's 'config/pagination.ts' and reboot.
```

**Resolution:** the message names the key and the domain; fix the value and reboot. See [Configuration — What gets validated at boot](./configuration.md#what-gets-validated-at-boot).

### `PageInvariantError`

| | |
|---|---|
| `code` | `"pagination-page-invariant"` |
| Fields | none — the message names the field |
| Fires when | A page class's constructor is given fields that cannot form a page: a size that is not a positive whole number, more items than the size allows, a cursor that is not a string, a `total` below zero, a window past the safe-integer ceiling, a `LinkedPage` link that disagrees with its cursor, a `LinkedOffsetPage` at the safe-integer ceiling that reports a next page it could not link to. |

```
A page cannot be built: links.next takes a URL exactly when nextCursor is present — received null while nextCursor is present
```

**Resolution:** a programming error at the construction site — the fields handed to `new Page(…)` / `new OffsetPage(…)` / `new LinkedPage(…)`. Nothing a client sends reaches a page constructor unjudged. See [Page objects — What a constructor refuses](./page-objects.md#what-a-constructor-refuses).

### `PaginationOptionError`

| | |
|---|---|
| `code` | `"pagination-option-invalid"` |
| Fields | `optionName: string` — the option as the caller wrote it (`defaultSize`, `maxSize`, `withTotal`, `maxLinkWindow`, `parameters.after`, `links.path`, `page`, `start`, `end`) |
| Fires when | An option given at a call site is outside its domain: a `defaultSize` or `maxSize` that is not a positive whole number or a `defaultSize` above `maxSize`; a `maxLinkWindow` that is neither a positive whole number nor `null`; a parameter rename that is empty, duplicated or a prototype key; a `links.query` key naming a page parameter; a `links.path` that is not same-origin; a `links.fragment` carrying `#`; a page number handed to `url()` or a range to `urlRange()` outside the whole numbers, or a range wider than `maxLinkWindow` allows (named as `end`). |

```
Pagination option 'links.path' is invalid: received '//evil.example/x' — use a same-origin, path-absolute reference such as '/v2/users' (no scheme or authority).
```

**Resolution:** a developer's option, never a client error — it is never rendered as a `4xx`. The message names the option and what it takes. See [Paginating requests — Per-call options](./paginating-requests.md#per-call-options) and [Links and URLs — The `links` options](./links-and-urls.md#the-links-options).

---

## `InvalidCursorException`

| | |
|---|---|
| Extends | `HttpException` (from `voltis/http`) — not `PaginationError` |
| `statusCode` | `400` |
| `code` | `"invalid_cursor"` |
| `cause` | The Database module's `InvalidCursorError` or `CursorDirectionError` that refused the cursor |
| Fires when | The request form of `paginate()` was given a cursor the walk refused: one that could not be decoded, was minted for another query, ordering or `scope`, was tampered with, expired with a rotated key — or a genuine cursor sent in the wrong direction. |

```
The pagination cursor is invalid. Request the first page again.
```

```
The cursor in 'before' was issued as a next cursor: send it as 'after'.
```

The default message says what to do and nothing about why: which check refused the token is exactly what an attacker probing cursors wants to learn, and no layer records it. The `cause` is the Database module's own refusal — `InvalidCursorError`, whose message is equally fixed and which carries no cause of its own — so the cause tells you *that* the codec refused the token, never *which* check did. The direction message is the one variant, and it is safe — the token was genuine and the parameter names are the request's own.

**Resolution:** none needed on the server — the framework's default handler renders it, JSON when the client accepts JSON (`{ "code": "invalid_cursor", "message": "400 The pagination cursor is invalid. Request the first page again." }`) and an HTML error page otherwise, and logs nothing: like every other 4xx, a refused cursor is a client mistake, not an incident. The client's only move is to request the first page again. To render it differently, or to note refusals in your own logs, register a handler for the class:

```typescript
// shared/Interface/Exceptions/InvalidCursorExceptionHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';
import { InvalidCursorException } from 'voltis/pagination';

export class InvalidCursorExceptionHandler extends HttpExceptionHandler
{
    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof InvalidCursorException)
        {
            // Send the client back to the first page of the same listing.
            return context.response.redirect(context.request.url.fullWithQuery({ after: [], before: [] }));
        }

        return null;
    }

    public override report(_error: unknown, context: Context): ExceptionReport
    {
        // A stale or edited cursor is a client mistake, not an incident — an info line, no stack.
        return ExceptionReport.info('A pagination cursor was refused.', { path: context.request.path });
    }
}
```

The class lives in `voltis/pagination` rather than `voltis/http` because this module is the HTTP-facing pagination layer; the Http module knows no pagination concept. It is dispatched, reported and rendered exactly like every other `HttpException` — see [Global exception handlers](../core-concepts/exception-handling.md#global-exception-handlers).

---

## The `422` shape

A request whose `size` or `page` is outside its domain, or which carries both cursors, is the ordinary `ValidationException` — not a pagination error at all — rendered as `422` with the code `validation_failed` and the rule messages under `errors`, keyed by the parameter name:

```json
{ "code": "validation_failed", "message": "422 The given data was invalid.", "errors": { "size": ["Must be between 1 and 100."] } }
```

See [Paginating requests — What the request is refused for](./paginating-requests.md#what-the-request-is-refused-for) for the full table, and [Exception handling — ValidationException](../core-concepts/exception-handling.md#validationexception--errors-payload) for the envelope.

---

## The cursor errors that stay in Database

`InvalidCursorError` (code `database-cursor-invalid`) and `CursorDirectionError` (code `database-cursor-direction`) are thrown by the keyset walk itself and belong to the `DatabaseError` family: the options form of `paginate()` throws them directly, and the request form translates them into `InvalidCursorException` with the original as its `cause`. They are documented on [Database — Errors](../database/errors.md#invalidcursorerror).

---

## Codes at a glance

| Class | `code` |
|---|---|
| `PaginationConfigMissingError` | `pagination-config-missing` |
| `PaginationConfigInvalidError` | `pagination-config-invalid` |
| `PageInvariantError` | `pagination-page-invariant` |
| `PaginationOptionError` | `pagination-option-invalid` |
| `InvalidCursorException` (an `HttpException`) | `invalid_cursor` |

---

## Related

- [Paginating requests](./paginating-requests.md) — where the `422` and the `400` arise, and the options that raise `PaginationOptionError`.
- [Configuration](./configuration.md) — the boot validation behind the two config errors.
- [Page objects](./page-objects.md) — the constructor refusals behind `PageInvariantError`.
- [Database — Errors](../database/errors.md#invalidcursorerror) — `InvalidCursorError` and `CursorDirectionError`, the causes behind `InvalidCursorException`.
- [Exception handling](../core-concepts/exception-handling.md) — how every exception here is dispatched, reported and rendered.

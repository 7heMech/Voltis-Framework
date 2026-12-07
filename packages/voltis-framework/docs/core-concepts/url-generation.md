# URL Generation

Voltis generates URLs to your application's routes from a single service, the `UrlGenerator`. Give a route a name, and you can build a URL to it from anywhere — a controller, a service, a queued job, a mail class — without hardcoding paths.

URL generation is **request-independent**: absolute URLs are built against the application URL you configure (`app.url`), never the incoming request's `Host` header. This is deterministic (the same call produces the same URL whether it runs inside a request or in a background job) and removes the Host-header spoofing surface that request-host-based generation carries — a signed password-reset link can never be minted pointing at an attacker-controlled host.

`app.url` is validated at boot: a malformed value fails loud with `InvalidApplicationUrlError` rather than shipping broken links. An app that builds no absolute URLs can set it to `""` to opt out — then any absolute build (the default) throws at the call, while `{ absolute: false }` relative URLs keep working. An empty `app.url` also leaves the [CSRF check](../session/csrf.md#where-the-request-came-from) no origin to compare a browser's `Origin` header with, so a form a browser posts over plain HTTP, away from `localhost`, is refused; an app that serves browsers sets `app.url` to the address they reach it at. An app that sends auth mail with links does not boot with it empty ([Setting up authentication](../auth/setting-up.md)).

> This page covers building URLs. To give a route a name in the first place, see [Named routes](./routing.md#named-routes). For tamper-proof links, see [Signed URLs](./signed-urls.md); for redirect responses, see [Redirects](./redirects.md).

---

## Getting a UrlGenerator

`UrlGenerator` is a framework service. Inject it through a constructor — the same way you inject any service — and the container resolves it:

```typescript
import { Context, Controller, HttpResponse, UrlGenerator, bindController } from "voltis/http";

export class InvoiceControllerDefinition extends Controller
{
    private readonly urls: UrlGenerator;

    public constructor(urls: UrlGenerator)
    {
        super();
        this.urls = urls;
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        // `id` comes from your domain — a fetched entity, a created record, etc.
        const id = 1;
        const link = this.urls.route("invoices.show", { id });

        return context.response.json({ link });
    }
}

export const InvoiceController = bindController(InvoiceControllerDefinition);
```

Outside a controller — in a module's `boot()` hook, a job, or a command — resolve it from the container:

```typescript
import { UrlGenerator } from "voltis/http";

const urls = await container.resolve(UrlGenerator);
const link = urls.route("invoices.show", { id: 42 });
```

> There is no global `route()` / `url()` helper. URL generation is a wired service you inject or resolve — the same dependency-injection contract as the rest of the framework. (To issue a *redirect* from a plain route handler without injecting anything, use [`context.redirect`](./redirects.md), which is threaded into every request.)

---

## Generating URLs to paths — `to()`

`to(path, query?, options?)` builds a URL for an arbitrary path. It is absolute by default, prefixing the configured `app.url`:

```typescript
urls.to("/docs");                       // https://app.example.com/docs
urls.to("/docs", { page: 2 });          // https://app.example.com/docs?page=2
urls.to("/docs", { page: 2 }, { absolute: false });   // /docs?page=2
```

Query parameters passed in the second argument are merged over any already present in the path (a passed key replaces an existing one) and serialised in a deterministic, sorted order.

### Always same-origin

Every URL `to()` produces is guaranteed to stay on your application's own origin — including the relative form under `{ absolute: false }`. A hostile path can never become an off-site URL: the generator coerces the input first, so the classic open-redirect vectors are neutralised automatically.

```typescript
urls.to("//evil.com", undefined, { absolute: false });   // /evil.com      (not //evil.com)
urls.to("/\\evil.com", undefined, { absolute: false });  // /evil.com      (backslash variant)
urls.to("https://evil.com", undefined, { absolute: false }); // /https://evil.com  (scheme neutralised)
```

`//evil.com` is a *protocol-relative* URL — placed in a `Location` header or `href` verbatim, a browser would send the user to `https://evil.com`. Backslash and tab-spliced variants (`/\evil.com`, `/<tab>/evil.com`) collapse to the same trick. Because of this guarantee you can pass a user-supplied path to `to()` (and to `route()` / `action()`, which share it) without it ever escaping your site.

This is why you can hand `context.redirect.to(userSuppliedPath)` untrusted input safely. Going off-site is a separate, explicit choice — see [Deliberately going off-site](#deliberately-going-off-site) below.

### Deliberately going off-site

`to()`, `route()`, and `action()` only ever produce same-origin URLs — there is no off-site mode on them, by design. When you genuinely need to reach another host, use the explicit tool for the job:

- **An off-site redirect** — [`context.redirect.away(url)`](./redirects.md#away-is-the-off-site-escape-hatch), or the lower-level [`context.response.redirect(url)`](./redirects.md#the-primitive--responseredirect) primitive when you already hold the URL string. Both write the `Location` header verbatim — neither coerces it.
- **An off-site URL string** — a plain string literal you control, or the fluent [`Uri`](#the-fluent-uri) builder, which wraps the platform `URL` and does **not** coerce, so it can address any host:

```typescript
import { Uri } from "voltis/http";

// A constant you control needs no generator at all.
const callbackUrl = "https://partner.example.com/oauth/callback";

// Or assemble one fluently — Uri never applies same-origin coercion.
const authoriseUrl = Uri.of("https://accounts.example.com/authorize")
    .withQuery({ client_id: "voltis-app", redirect_uri: callbackUrl })
    .toString();
```

Both paths intentionally skip the same-origin coercion, so the safety contract flips: **never pass them unvalidated user input** — that is the very open-redirect hole `to()` / `route()` close. Treat an off-site target as trusted configuration, not request data.

---

## Generating URLs to named routes — `route()`

`route(name, parameters?, options?)` builds a URL for a [named route](./routing.md#named-routes), substituting parameters into the path:

```typescript
// Route:  router.get("/users/:id", UserController.show).name("users.show");
urls.route("users.show", { id: 1 });    // https://app.example.com/users/1
```

### Route parameters

Each path parameter is looked up by name, validated against the route's inline constraint (if any), and percent-encoded:

```typescript
// Route:  router.get("/posts/:slug([a-z0-9-]+)", ...).name("posts.show");
urls.route("posts.show", { slug: "hello-world" });   // .../posts/hello-world
```

Wildcard (`*`) and greedy (`**`) segments are supplied under the keys `wildcard` and `greedyWildcard` — the same keys the router exposes them under in `request.params`:

```typescript
// Route:  router.get("/files/**", ...).name("files.show");
urls.route("files.show", { greedyWildcard: "2025/report.pdf" });  // .../files/2025/report.pdf
```

A required parameter with no supplied value throws `MissingRouteParameterError`; a value that fails the route's constraint throws `InvalidRouteParameterError`. Both fail loud rather than emitting a broken URL.

### Extra parameters become a query string

Any parameter that is not consumed by the path is appended as a query-string parameter, sorted by key:

```typescript
urls.route("users.show", { id: 1, tab: "billing" });   // .../users/1?tab=billing
```

### Absolute vs relative

URLs are absolute by default. Pass `{ absolute: false }` for a path-and-query-only URL — useful for same-origin links and `Location` headers:

```typescript
urls.route("users.show", { id: 1 });                     // https://app.example.com/users/1
urls.route("users.show", { id: 1 }, { absolute: false }); // /users/1
```

A path-only URL is put under the path `app.url` holds, so an application served below a path links within it: with `app.url` set to `https://example.com/shop`, the second call above gives `/shop/users/1`. It stays on the application's own origin whatever that path holds.

An unknown route name throws `UnknownRouteNameError`.

---

## Generating URLs to controller actions — `action()`

If you prefer to address a route by its controller action rather than a name, `action(...)` resolves the route bound to a controller-action reference:

```typescript
import { UserController } from "@modules/Users/Interface/Controllers/UserController";

urls.action(UserController.show, { id: 1 });   // https://app.example.com/users/1
```

`UserController.show` is the same action reference you pass to the router when registering the route. The action must be bound to exactly one route — an unbound action throws `UnknownRouteActionError`, and an action bound to more than one route throws `AmbiguousRouteActionError` (give the intended route a name and use `route(...)` instead).

---

## The fluent `Uri`

`Uri` is an immutable URI value object for building or adapting a URL piece by piece. Every `with*` method returns a **new** `Uri`, leaving the original untouched:

```typescript
import { Uri } from "voltis/http";

const uri = Uri.of("https://example.com/path?a=1")
    .withScheme("http")
    .withHost("test.com")
    .withPort(8000)
    .withQuery({ page: 2 })
    .withFragment("section-1");

uri.toString();   // http://test.com:8000/path?a=1&page=2#section-1
```

Accessors expose each component: `scheme`, `host`, `port` (`number | null`), `path`, `query`, `fragment`. `withQuery(...)` merges over the existing query; `withoutQuery()` clears it; `withPort(null)` removes an explicit port.

### From a generated URL

Every generator method has a `Uri`-returning companion, so you can generate and then adapt in one expression:

```typescript
urls.routeUri("users.show", { id: 1 }).withFragment("bio").toString();
// https://app.example.com/users/1#bio
```

The companions are `toUri`, `routeUri`, `signedRouteUri`, `temporarySignedRouteUri`, and `actionUri` — each mirrors the string method of the same root name and returns an absolute `Uri`.

### From the current request

`request.uri()` returns the current request's effective (proxy-aware) URL as a `Uri`, a convenient starting point for deriving a related link:

```typescript
const nextPage = context.request.uri().withQuery({ page: 2 }).toString();
```

---

## Links in a mail

A mail class and a mail view have their own link helpers, `route()`, `url()`, `signedRoute()` and `temporarySignedRoute()`, built on this generator. Each always returns a full URL on `app.url`, with no option for a path: a mail is read in an inbox, which has no page a path could be read against, and it is often built with no request at all, in a queue worker. So `app.url` must be right in every process that sends mail, the queue workers included, and an app whose `app.url` is `""` cannot build a link in a mail ([Mail views — Links](../mail/mail-views.md)).

---

## When generation fails

URL generation failures are programmer errors — a wrong route name, a missing parameter, a value that violates a constraint — so they **throw** rather than returning a broken string. The errors are a small family:

| Error | Thrown when |
|---|---|
| `UnknownRouteNameError` | `route(...)` is called with a name no route was registered under |
| `MissingRouteParameterError` | a required path parameter (or `wildcard` / `greedyWildcard`) has no value |
| `InvalidRouteParameterError` | a value fails the route's inline `(regex)` constraint |
| `UnknownRouteActionError` | `action(...)` references an action no route uses |
| `AmbiguousRouteActionError` | `action(...)` references an action bound to more than one route |

They surface through the standard [exception pipeline](./exception-handling.md) (a `500` by default — they signal a bug in your URL-building call, not a client error).

### Catching them

All of these share a base class, `RouteUrlGenerationError`. The base **and** every subclass are exported from `voltis/http`, so you can register one handler for the whole family — dispatch walks the prototype chain, so the closest registered match wins — or a specific subclass for a tailored response:

```typescript
import { RouteUrlGenerationError, UnknownRouteNameError } from "voltis/http";

// In bootstrap/HttpKernel.ts, on the `exceptionHandlers` field:
{ exceptions: [UnknownRouteNameError], handler: UnknownRouteExceptionHandler }   // just this one
{ exceptions: [RouteUrlGenerationError], handler: ReverseRoutingExceptionHandler } // the whole family
```

`DuplicateRouteNameError` and `InvalidRouteNameError` are part of the same family but are raised at boot (during route registration / compilation), not while generating a URL — so they fail the boot loudly rather than reaching a request-time handler.

### When `app.url` cannot be used

`InvalidApplicationUrlError`, also exported from `voltis/http`, is not part of the family. Its `code` is `http-invalid-application-url`, and it is thrown:

- **at boot,** when `app.url` is missing from `config/app.ts`, or is not `""` and not a well-formed absolute `http(s)` URL;
- **at the call,** when a full URL is asked for while `app.url` is `""`, which is what every link helper in a mail asks for:

```
Cannot build an absolute URL: 'app.url' is empty (the opt-out value). Set 'app.url' to your public URL, or pass { absolute: false } for a relative URL. A link in a mail is always a full URL, so an app that sends mail with links needs 'app.url' set.
```

Thrown at the call, it is a programmer error like the family above, a `500` by default. Set `app.url` to the application's public URL.

---

## Related

- [Views — Links and redirects](../views/links-and-redirects.md) — `this.route()` and `this.url()` in a view, which write paths, and `{ absolute: true }` for a full URL.
- [Named routes](./routing.md#named-routes) — giving routes the names `route(...)` looks up, group name prefixes, and `request.routeIs(...)` introspection.
- [Signed URLs](./signed-urls.md) — `signedRoute` / `temporarySignedRoute` for tamper-proof links, built on the generator above.
- [Redirects](./redirects.md) — `context.redirect.route(...)` issues a redirect to a named route using this same generator.
- [The request URL](./http/url.md) — `request.url` (the inbound, proxy-aware URL) behind `request.uri()`.
- [Pagination — Links and URLs](../pagination/links-and-urls.md) — why pagination links are built from the request rather than from `app.url`.
- [Pagination — Signed URLs and pagination](../pagination/paginating-requests.md#signed-urls-and-pagination) — `hasValidSignatureWhileIgnoring()` for a signed listing that pages.
- [Controllers](./controllers.md) — the controller-action references `action(...)` resolves, and how services are injected.
- [Mail views](../mail/mail-views.md) — the link helpers of a mail class and a mail view, which always give a full URL on `app.url`.

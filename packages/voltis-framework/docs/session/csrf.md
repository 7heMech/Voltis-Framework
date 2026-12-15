# CSRF protection

A cross-site request forgery makes a visitor's browser send a request to your app that the visitor never meant to send. A page on another site can hold a form that posts to your app, or a script that sends a request there, and the browser adds your app's cookies to it, the session's cookie included. Without a check, your app would take that request as the signed-in visitor's own.

`VerifyCsrfTokenMiddleware`, from `voltis/session`, is that check. A new app's web group runs it on every route, so a route in the web group is protected with nothing to write.

---

## Where it runs

The web group is declared in `shared/SharedModule.ts`, and the CSRF check comes straight after the session's middleware:

```typescript
// shared/SharedModule.ts, in middleware()
group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);
```

- **It needs the session started first,** since the token it checks is the session's. Placed before `SessionMiddleware`, or on a route without it, it throws `SessionNotStartedError` when it comes to read the token.
- **A route in the web group is checked.** A route outside it is not, which is right for a route another program calls ([Routes a script calls](#routes-a-script-calls)).
- **The server warns as it starts** about every route that keeps a session and can change something without the check, on the `Session` channel, naming each route by its method and path. Add `VerifyCsrfTokenMiddleware` after `SessionMiddleware` on such a route, or take the session off a route that needs none.

---

## Which requests are checked

`GET`, `HEAD` and `OPTIONS` pass unchecked. Every other method is checked: `POST`, `PUT`, `PATCH` and `DELETE`.

A request is judged by the method it is handled as, `request.method`. With `http.allowMethodSpoofing` on, a form that posts with `_method=DELETE` in its address is handled, and checked, as a `DELETE` ([Requests — A form naming another method](../core-concepts/http/request.md#a-form-naming-another-method)).

### A `GET` never changes anything

HTTP defines `GET`, `HEAD` and `OPTIONS` as requests that change nothing, and a link, a bookmark or an address typed in cannot carry a token, so they pass. That only holds if your app keeps to it.

The session's cookie is `SameSite=Lax`, which stops a hidden image, a frame or a script on another site from sending it. But a link the visitor clicks on another site, or a page that sends the visitor on to your app, does carry it, and a `GET` is never checked. So a `GET` route that changes something can be triggered by any site that gets a visitor to follow a link.

**Put anything that changes data behind `POST`, `PUT`, `PATCH` or `DELETE`.** The framework's own links keep to this: a password reset link or a magic sign-in link opens a page, and the page posts the link's token, with the session's CSRF token, when the visitor presses its button ([Passwords — Why a link opens a page with a button](../auth/passwords.md#why-a-link-opens-a-page-with-a-button)).

---

## Where the request came from

Before it reads the token, the check asks where the request came from, from headers a browser sets itself and a page's scripts cannot change:

- **`Sec-Fetch-Site`, when the request has one, decides.** `same-origin` is a page of your app, and `none` is the visitor acting directly, such as by typing an address. Every other value is another site, `same-site` included: a sibling subdomain is another origin, whose scripts could otherwise act with the visitor's session.
- **With no `Sec-Fetch-Site`, the `Origin` header must name `app.url`'s origin.** The comparison is with `app.url` in `config/app.ts`, never with the `Host` header, which the client sets. Scheme, host and port must all match.
- **With neither header, or with `Origin: null`,** the request says nothing usable about where it came from, and the token alone decides.

A request from another site is refused before the session is read, with nothing stored for it.

Three things follow:

- **`app.url` must be the address a browser reaches your app at.** A browser sends no `Sec-Fetch-Site` to an address that is plain HTTP and not `localhost`, such as `http://192.168.1.20`, so its `Origin` is compared with `app.url`. If `app.url` names another address, every post from your own pages is refused as coming from another site.
- **An empty `app.url` matches no `Origin`,** so on plain HTTP away from `localhost` every post a browser sends is refused.
- **A page served with `Referrer-Policy: no-referrer` sends `Origin: null`** on its form posts there, so such a post is decided by its token alone.

---

## The token

Every session has one CSRF token, made the first time something asks for it, which stores the session.

- **`context.session.csrfToken()`** returns it, in a new disguise each time, so the text differs on every page and nothing about the token can be learnt from the size of a compressed page.
- **`context.session.verifyCsrfToken(candidate)`** answers whether `candidate` is the token, in any of its disguises. It takes the same time whatever the candidate.
- **The token is replaced** when the session's user changes, as when someone signs in or out, and when the session is invalidated. A page loaded before either holds a token that no longer works.

A request sends the token in one of two places:

- **The `X-CSRF-Token` header,** which is what a page's scripts use.
- **The `_token` field of a form,** read only when the request has no `X-CSRF-Token` header and its body is a form (`application/x-www-form-urlencoded` or `multipart/form-data`).

A token in a JSON body is never read.

### How a page gets the token

- **A server-rendered form** writes it with `csrfInputField()`, a hidden `_token` field ([Views — Forms](../views/forms.md#the-csrf-token)).
- **A server-rendered page's scripts** read it from the `csrf-token` meta tag that `csrfMetaTag()` writes into the page's `<head>`.
- **Every answer carries the current token** in its `X-CSRF-Token` header, when the session has one and the request did not come from another site. No token is made for this, so a visitor who only reads pages is never given a session by it.
- **The browser client keeps it with no code of yours.** `voltis/client` sends the token on every call but a `GET`, keeps the one each answer carries, and writes it into the page's `csrf-token` meta tag. A page whose shell holds no token, as a new app's Vue pages do, since they open outside the web group, gets one from the route the client's `csrfTokenPath` names before its first call that needs one: a new app's client names `/data/csrf-token`, from `shared/Interface/Routes/csrf.routes.ts`. After a sign-out, `forgetCsrfToken()` drops the token the ended session had ([The browser client](../frontend/client.md)).
- **A request refused for a token that is out of date is sent again by the client,** once, with the token the refusal carried. The check refuses a request before any of your code runs, so nothing is done twice.

### A page's own `fetch()`

A page that calls your app with `fetch()` rather than the client reads the meta tag for its first request, and then keeps the token each answer carries, since the token changes when someone signs in or out:

```typescript
// Illustrative — a page's own script, without voltis/client
let csrfToken = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';

async function saveNote(text: string): Promise<Response>
{
    const response = await fetch('/action/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ text }),
    });

    csrfToken = response.headers.get('X-CSRF-Token') ?? csrfToken;

    return response;
}
```

### A route that reads its body as a stream

Reading a form's `_token` field reads the whole body, so a route that reads its body as a stream is sent the token in the `X-CSRF-Token` header ([Request body streaming](../core-concepts/http/request-body-streaming.md)).

### From the command line

A script that drives your routes by hand, such as `curl`, does what a page does: it keeps the session's cookie, asks a route in the web group for the token, and sends the token back in the header. With a new app's `/data/csrf-token` route:

```bash
curl -c jar -b jar -D - -o /dev/null http://127.0.0.1:3000/data/csrf-token
```

The answer's headers include `X-CSRF-Token`. Send that value back:

```bash
curl -c jar -b jar -X POST -H "X-CSRF-Token: <the token>" -H "Content-Type: application/json" \
    -d '{"email":"ada@example.com","password":"correct horse 9!"}' \
    http://127.0.0.1:3000/action/users/sign-in
```

Signing in gives the session a new token, which that answer carries in its own `X-CSRF-Token` header for the next request.

---

## When a request is refused

| Code | Exception | When | What the client is told |
|---|---|---|---|
| `csrf_cross_site_request` | `CsrfOriginException` | The request came from another site | *The request was sent from another site, so it was refused.* |
| `csrf_token_mismatch` | `CsrfTokenMismatchException` | The token was missing, or is not the session's | *The request has no CSRF token. Reload the page and try again.*, or *The request's CSRF token is invalid or has expired. Reload the page and try again.* |

Both are answered with a `403`, in JSON for a script and as an error page for a browser. Both come from `voltis/http`.

- **The client is told only what was wrong with its request.** Each exception's own `message`, which says why and what to do next, stays on the server, for the log and your app's handlers.
- **A refused request changes nothing.** The check runs before your route's code.
- **A request from another site is never given a token,** and nothing is stored for it.
- **A request from one of your own pages that is refused for its token** is given a token with the refusal, when its session had none, so the page can send it again.

Each exception carries what the check saw: `comparedOrigins`, with the request's `secFetchSite` and `originHeader` beside your app's `applicationOrigin`; and on `CsrfTokenMismatchException`, `hasSubmittedToken` and `isFromOwnPage`.

### A form left open too long

A form sent from one of your own pages whose token is no longer the session's, most often because the page stayed open until its session ended, is sent back to its page rather than answered with a `403`. It is answered with a `303` to the page it came from, with a message under the `_token` field: *This page was open for too long before the form was sent. Please send it again.* A view shows it with `errors('_token')` ([Views — Forms](../views/forms.md)).

It is sent back only when the request asks for an HTML page, and has a session to flash the message to. What was typed is flashed back too, but only when the request arrived with a stored session, so a request with none stores one small session at most.

### Answering a refusal yourself

A mapping on your `HttpKernel` takes over the refusals. This handler records each one at info level, so they show in production where debug records are dropped, and leaves the answer to the framework:

```typescript
// shared/Interface/Exceptions/CsrfRefusalExceptionHandler.ts
import { CsrfOriginException, ExceptionReport, HttpExceptionHandler } from 'voltis/http';
import type { Context } from 'voltis/http';

export class CsrfRefusalExceptionHandler extends HttpExceptionHandler
{
    public override report(error: unknown, context: Context): ExceptionReport
    {
        const reason = error instanceof CsrfOriginException ? 'it came from another site' : 'its token was missing or out of date';

        return ExceptionReport.info(`A request was refused because ${ reason }.`, { path: context.request.path });
    }
}
```

```typescript
// bootstrap/HttpKernel.ts, in the exceptionHandlers field
{
    exceptions: [CsrfOriginException, CsrfTokenMismatchException],
    handler: CsrfRefusalExceptionHandler,
},
```

Its `render()` is the base's, which returns `null`, so the framework still answers each refusal, the redirect for a stale form included ([Exception handling](../core-concepts/exception-handling.md)).

---

## Routes a script calls

A route another program calls, such as a webhook or an API, has no session and no page to carry a token, so it belongs in a group without the CSRF check: a new app's API group, which holds no middleware, or a group of your own. A request that says nothing of where it came from and carries no token is refused, which is what a program that is not a browser sends to a route in the web group.

---

## What else it changes

- **`X-CSRF-Token` may not be named in CORS's `exposedHeaders`.** An app that names it fails the boot, so a script on another origin can never read the token ([CORS](../core-concepts/http/cors.md)).
- **Every response of a route in the web group is private to caches,** since it carries the session's token, and its `Vary` header names `Cookie`. A page you want a shared cache such as a CDN to store goes outside the web group ([Caching](../core-concepts/http/caching.md)).
- **With `session.enabled` off,** there is no session to hold a token, so the check judges only where a request came from, and the server does not warn about routes without it.

---

## Finding why requests are refused

A refusal is a `4xx`, which the framework does not log as an error. Each CSRF refusal is recorded instead at debug level, on the `HTTP` channel, with:

- `method`, `path`, `requestId` and `code`;
- `secFetchSite` and `originHeader`, what the request said of where it came from, each cut to a fixed length;
- `applicationOrigin`, `app.url`'s origin, which is `null` when `app.url` is empty;
- on a token refusal, `hasSubmittedToken`.

No token is ever written to the log.

To see them, lower the log level to `debug`: `LOG_LEVEL=debug` in a new app, whose framework channels follow the global level unless `config/logging.ts` gives them one of their own ([Logging](../logging/index.md)). Then:

- **Refusals from another site whose `originHeader` is your app's real address mean `app.url` is wrong.** Set it to the address the browser uses.
- **Token refusals that said nothing of where they came from** are a client that is not a browser calling a route in the web group. Move that route to a group without the check, or have the client send the token as a page does.

---

## A front end on another origin

A front end on another origin, such as `app.example.com` calling `api.example.com`, is refused: a sibling subdomain is another origin. Serve the front end from your app's own origin, as a new app's Vue front end is. Signing in from another origin is [not here yet](../auth/not-here-yet.md).

---

## Related

- [Security](./security.md) — the session's other protections: the ID, fixation, expiry, the cookie and caching.
- [Views — Forms](../views/forms.md#the-csrf-token) — `csrfInputField()`, `csrfMetaTag()`, and showing a form's errors.
- [The browser client](../frontend/client.md) — how `voltis/client` keeps the token, and `csrfTokenPath`.
- [Middleware groups](../core-concepts/middleware-groups.md) — the web group and the API group.
- [Protecting routes](../auth/protecting-routes.md) — the web and auth groups for signed-in users.
- [Exception handling](../core-concepts/exception-handling.md) — how the refusals are answered, and mapping a handler of your own.
- [Staying secure](../security/staying-secure.md) — the tips that keep a Voltis app secure, the CSRF check among them.

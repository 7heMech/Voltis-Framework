# Security

A session decides who a request is, so most attacks on a web application go through it. This page lists what an attacker might try, what stops it, and, as plainly, what the session does not do.

---

## The ID and its hash

A session is named by an opaque ID: 256 random bits, made by the framework's hasher, carried in the session's cookie.

- **Only its SHA-512 hash is stored.** A request finds its session by hashing the cookie's ID and looking the hash up. Someone who reads the table, a backup or a replica learns no ID a browser could present.
- **Nothing secret leaves the store.** The ID and its hash never appear in a log line, an event, an error message, `session.all()`, `session.id`, or a dump of the session object (`console.log(context.session)` shows neither). What identifies a session everywhere else is its row's id, a plain uuid.

---

## Session fixation

An attacker who can make a victim's browser use an ID the attacker knows, then waits for the victim to sign in, would share the signed-in session. The session prevents both halves:

- **An ID the server did not issue is never adopted.** A cookie that does not decrypt, is not shaped like an ID, or names no live session is treated as no session. Nothing from the request becomes an ID: a write starts a new session, under a new ID the framework made.
- **The ID changes whenever the session's user does.** `attachUser()` and `detachUser()` give the session a new ID, and the ID it had stops working at that request's save. An ID an attacker learned before a user was attached names nothing afterwards, and a request the attacker started earlier cannot write into the signed-in session ([Every write is fenced](./storage-and-saving.md#every-write-is-fenced)).

`regenerate()` does the same for a change of privilege of your own ([Users and devices](./users-and-devices.md#a-new-id-regenerate)).

---

## Expiry

Expiry is decided by the server, on every request, by the application's clock:

- **Idle timeout:** a session unused for longer than `session.idleTimeout` (seven days by default) no longer loads.
- **Absolute timeout:** a session older than `session.absoluteTimeout` (thirty days by default) no longer loads, however much it is used. Attaching a user starts the count again.

The cookie's own lifetime never outlasts the session's deadline, so a browser drops the cookie when the session ends. An expired session never loads whether or not its row is still in the table: pruning only frees space ([Commands and pruning](./commands-and-pruning.md)).

A revoked session stops working on its next request, including one of its requests already running ([Managing sessions](./managing-sessions.md#revoking)).

---

## The cookie

The session's cookie sets every one of its attributes itself, and never takes the cookie jar's defaults, so a jar-wide setting can never weaken it.

- **Always encrypted and authenticated.** Its value is encrypted by the cookie jar, so a value edited in the browser fails to decrypt and is treated as no session. The boot fails in every configuration that would send it plain: `http.cookies.encrypt` off, the cookie's name in `http.cookies.except`, or no cookie jar in the app.
- **`HttpOnly`,** so no script in the page can read it.
- **`SameSite=Lax` by default,** or `Strict`, so a browser leaves it off requests that other sites start in the background. `None` is not offered: the CSRF middleware refuses every request another site sends that would change something, so the cookie would gain such a site nothing.
- **`Secure`** in production and on any request that arrived over HTTPS, with `secure: 'auto'`, so local development needs no certificate. `true` marks it always.
- **Host-only,** sent only to the host that set it, unless `session.cookie.domain` names a domain, which sends it to that domain's every subdomain.

**Use a `__Host-` name in production.** A browser accepts a `__Host-` cookie only from the exact host, over HTTPS, with the path `/` and no domain, so no other subdomain can plant one. Since a plain HTTP request in development cannot carry it, choose the name by environment:

```typescript
// config/session.ts (abridged)
import { env } from 'voltis/config';
import type { ApplicationEnvironment } from 'voltis/config';

const isProduction = env<ApplicationEnvironment>('APP_ENV', 'development') === 'production';

// …
    cookie: {
        name: isProduction ? '__Host-user_session' : 'user_session',
        path: '/',
        domain: null,
        secure: 'auto',
        // …
    },
```

The boot refuses a `__Host-` or `__Secure-` name that would be sent without `Secure`, and a `__Host-` name with a domain or a path other than `/`.

**Two cookies of the session's name in one request are treated as no session.** A sibling subdomain, or a path below the app's, can plant a second cookie of the same name, and which of the two the browser lists first cannot be trusted. A browser also sends two after `session.cookie.path` or `session.cookie.domain` changes while the name stays the same, until the older cookie expires, so **change the cookie's name whenever you change its path or domain.** A request with two is logged at debug level on the `Session` channel.

---

## Caching

A response built for one visitor must never be stored by a shared cache, such as a CDN or a proxy, which would hand it, and any cookie it sets, to the next visitor.

- **Every response is private unless your code declares it public.** One with no `Cache-Control` of its own leaves as `private, no-cache`.
- **A response that sets any cookie, or that used the session, is never shared,** whatever cache headers your code gave it: `public` and `s-maxage` are removed, `private` is added, and the CDN-only cache headers are removed.
- **A response that carries the session's own cookie leaves as `private, no-store`.**
- **A response that used the session carries `Vary: Cookie`,** so a browser cache keeps one copy per cookie.

What no header can do: stop a CDN rule that ignores the origin's headers, such as "cache everything". Such a rule must leave out every route that sets a cookie or uses the session. [Caching](../core-concepts/http/caching.md#a-response-for-one-visitor-is-never-shared) covers this in full, with the patterns that keep public pages cacheable.

---

## A front end on another origin

A front end served from another origin, such as `app.example.com` calling `api.example.com`, cannot yet use the session for anything that changes something. *Not yet implemented*: sessions for a front end on another origin.

- **On the same site,** the same host or a sibling subdomain, the browser sends the session's cookie, so a request that only reads works with `credentials: 'include'` and `cors.credentials` on in `config/cors.ts` ([CORS and sessions](../core-concepts/http/cors.md#cors-and-sessions)). A request that would change something is refused by the [CSRF middleware](#csrf), which lets through only the application's own pages: a sibling subdomain is another origin, and its scripts could otherwise act with the visitor's session. Serve the front end from the application's own origin, as a new app's Vue front end is.
- **On another site,** the browser leaves a `SameSite=Lax` cookie off its requests, so it cannot use the session at all. A front end on another site will sign in with API tokens instead, which are *Coming soon*.
- **In development,** `localhost` and `127.0.0.1` are different sites, so a front end and an API opened under one each are on different sites ([CORS — In development](../core-concepts/http/cors.md#in-development)).

---

## Flashed input

By default `flashInput()`, and so `withInput()`, keeps no password, no token and no file. It leaves out every uploaded file, a form's own `_token` field, and, at any depth, every field whose name contains an entry of `session.input.neverFlashContaining` or is an entry of `session.input.neverFlash`. The first list is `password` and `token` by default, the second is empty, and case does not matter in either: `newPassword`, `PASSWORD` and `reset_token` are all left out. So a password is not written to the session table to fill a form in again, unless an app takes `password` off the list ([Flash data and redirects](./flash-data-and-redirects.md#errors-and-input-for-a-form)).

---

## Stored rows are untrusted

A row in the session table may have been edited by hand, or written by code other than the session's. Every field is checked to its domain as it is read, and a row that fails reads as no session, logged as a warning. A stored value is decoded so that no key in it can give an object a prototype ([PlainDataCodec](../utilities/plain-data-codec.md)).

---

## CSRF

A cross-site request forgery makes a victim's browser send a request, with its cookies, that the victim never meant to. `SameSite=Lax` already keeps the session's cookie off most of them. `VerifyCsrfTokenMiddleware`, from `voltis/session`, covers the rest, and a new app's web group runs it on every route:

```typescript
// shared/SharedModule.ts (abridged)
group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware]);
```

`GET`, `HEAD` and `OPTIONS` pass. Every other request, judged by the method it is handled as, goes through two checks:

- **Where it came from.** The browser says so itself, in the `Sec-Fetch-Site` header, or, where it sends none, the `Origin` header, which must name `app.url`'s origin. A request a page of any other origin sent, a sibling subdomain included, is refused with a `403` whose code is `csrf_cross_site_request` and whose message is "The request was sent from another site, so it was refused." Nothing is stored for it, and its answer carries no token.
- **The token.** It is read from the `X-CSRF-Token` header, or, when the request has no such header and its body is a form, from the form's `_token` field. It is never read from a JSON body. A request with no token, or one that is not the session's, is refused with a `403` whose code is `csrf_token_mismatch`. The answer says only that the token was missing ("The request has no CSRF token. Reload the page and try again.") or invalid ("The request's CSRF token is invalid or has expired. Reload the page and try again."). The exception's own message, which explains why and what to do next, stays on the server, for the log and the application's handlers.

The session owns the token:

- **`session.csrfToken()`** returns the token, made on its first call, which stores the session. The session keeps one token, and each call returns it in a new disguise, so the text differs every time and nothing about the token can be learnt from the size of a compressed page.
- **`session.verifyCsrfToken(candidate)`** answers whether `candidate` is the token, in any of its disguises. The comparison takes the same time whatever the candidate, so it leaks nothing about the token.
- **The token is replaced** when the session's user changes and when the session is invalidated.
- **A view writes it for you:** `csrfInputField()` writes the hidden `_token` field a form posts, and `csrfMetaTag()` the `csrf-token` meta tag a page's scripts read ([Views — Forms](../views/forms.md#the-csrf-token)).
- **Every answer carries the current token** in an `X-CSRF-Token` header, when the session has one and the request did not come from another site. The [browser client](../frontend/client.md) keeps it, so a page's scripts need no code for the token. No CORS list may expose that header: naming it in `exposedHeaders` fails the boot.

A page left open until its session ended still holds the old token. Its next request is refused, but as one of the application's own pages it is given a new token with the refusal: the browser client sends the request once more with it, and a form is sent back to its page with a message under `_token`.

A route another program calls, such as a webhook or an API, has no session and no page to carry a token, so it belongs in a group without this middleware, as a new app's API group is. With `session.enabled` off, the middleware checks only where a request came from.

---

## What the session does not do

- **It does not bind a session to its user agent or IP address.** Both change in normal use (a browser update, a phone moving between networks), and an attacker can copy a user agent.
- **It does not limit how many sessions a user has.** List them and revoke the ones you no longer want with `SessionManager`.
- **It does not encrypt the values stored in the table.** The cookie is encrypted; the payload is a plain `jsonb` document. Keep secrets you would not store in your database out of the session.
- **It does not cap a session's size.** Keep large data in tables of your own and store their ids.
- **It does not sign users in.** That is the authentication module's job, *Coming soon* ([User binding](./users-and-devices.md#user-binding)).

---

## Related

- [Views — Forms](../views/forms.md#the-csrf-token) — the view helpers that write the session's CSRF token into a form and into the page's `<head>`.
- [Caching](../core-concepts/http/caching.md) — the private default, the shared-cache guard, and caching public pages at a CDN.
- [Cookies](../core-concepts/http/cookies.md) — the cookie jar, its encryption, and `hostOnly()`.
- [CORS](../core-concepts/http/cors.md#cors-and-sessions) — a credentialed front end on another origin.
- [Storage and saving](./storage-and-saving.md) — the fenced writes that make rotation and revocation final.
- [Configuration](./configuration.md) — every setting this page names.
- [Deployment](../deployment/config-and-env-in-production.md) — the session's lines on the production checklist.

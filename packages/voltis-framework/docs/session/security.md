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
- **`SameSite=Lax` by default,** or `Strict`, so a browser leaves it off requests that other sites start in the background. `None` is not offered until the CSRF middleware exists.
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

A front end served from another origin, such as `app.example.com` calling `api.example.com`, uses the session with credentials:

- **On the same site,** the same host or a sibling subdomain, it works: the front end sends `credentials: 'include'`, and `cors.credentials` is on in `config/cors.ts`. The CORS headers are kept on every response, an error's included ([CORS and sessions](../core-concepts/http/cors.md#cors-and-sessions)).
- **On another site,** the browser leaves a `SameSite=Lax` cookie off its requests, so it cannot use the session. That needs `SameSite=None`, which waits for the CSRF middleware, and would still not reach Safari, which blocks cookies on requests to another site. A front end on another site will sign in with API tokens instead, which are *Coming soon*.
- **In development,** `localhost` and `127.0.0.1` are different sites, so a front end and an API opened under one each are on different sites ([CORS — In development](../core-concepts/http/cors.md#in-development)).

---

## Flashed input

`flashInput()`, and so `withInput()`, never keeps a password or a file. It leaves out every uploaded file, and every field named in `session.input.neverFlash`, at any depth. Case does not matter: with `password` listed, a field named `Password` or `PASSWORD` is left out too. A password is never written to the session table to fill a form in again ([Flash data and redirects](./flash-data-and-redirects.md#errors-and-input-for-a-form)).

---

## Stored rows are untrusted

A row in the session table may have been edited by hand, or written by code other than the session's. Every field is checked to its domain as it is read, and a row that fails reads as no session, logged as a warning. A stored value is decoded so that no key in it can give an object a prototype ([PlainDataCodec](../utilities/plain-data-codec.md)).

---

## CSRF

A cross-site request forgery makes a victim's browser send a request, with its cookies, that the victim never meant to. `SameSite=Lax` already keeps the session's cookie off most of them, and a CSRF token covers the rest.

The session owns that token:

- **`session.csrfToken()`** returns the token, made on its first call, which stores the session. Put it in a form's hidden field or a request header.
- **`session.verifyCsrfToken(candidate)`** answers whether `candidate` is the token. The comparison takes the same time whatever the candidate, so it leaks nothing about the token, and anything but a non-empty string is refused.
- **The token is replaced** when the session's user changes and when the session is invalidated.
- **A view writes it for you:** `csrfInputField()` writes the hidden `_token` field a form posts, and `csrfMetaTag()` the `csrf-token` meta tag the [browser client](../frontend/client.md) reads and sends back as `X-CSRF-Token` ([Views — Forms](../views/forms.md#the-csrf-token)).

The middleware that checks the token on every request that changes state is *Not yet implemented*: it arrives with the authentication work. Until then, a route that changes state can check it itself:

```typescript
// Illustrative — in a controller action, the token sent in a header
if (context.session.verifyCsrfToken(context.request.header('X-CSRF-Token')) === false)
{
    throw new ForbiddenException('The request did not carry this session\'s CSRF token.');
}
```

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

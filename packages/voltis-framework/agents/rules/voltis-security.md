# Voltis security checklist

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before you finish any task, and go through each line the change touches. Voltis is secure by default where it can be; the lines below are the part that is the app's to do. Each line names the page that explains it, under `../../docs/`. The detail of each area is in its own rule file.

## Secrets and settings

- **Secrets live only in the environment:** declared in `env.schema.ts`, set in `.env` or the server's environment, and never written in code, a `config/*.ts` file, `.env.example`, a test or a commit (`config/env.md`).
- **No `process.env` or `Bun.env`.** Code reads settings with `config()` (`config/index.md`).
- **`APP_KEY` and `APP_HASH_PEPPER` are long, random, different in each environment,** and kept out of the repository (`encryption/configuration.md`, `hashing/pepper.md`).
- **Browser code imports nothing of the server's:** only `voltis/client` from the framework, and never `config/`, `.env` or a server file that imports another `voltis/*` path, since what it imports is sent to every visitor (`frontend/browser-and-server-code.md`).
- **No secret in a session value or a job's payload.** Both are stored as they are; pass an id and read the secret where it is used (`session/security.md`, `logging/masking.md`).

## Routes and access

- **The server's middleware protects a route.** A route for signed-in users is in `[HttpGroup.Web, HttpGroup.Auth]`; a Vue route's `meta`, such as `requiresAuth`, only decides what the browser shows (`auth/protecting-routes.md`).
- **An admin-only route has a middleware of the app's own** that reads a column of the users table, beside the web and auth groups (`auth/protecting-routes.md`).
- **A record found by an id from the request is checked against the signed-in user** before it is shown or changed. Voltis has no roles or policies to do it for you (`auth/not-here-yet.md`).
- **An action that matters, such as a payment or an invitation, needs a verified address:** its route has `RequireVerifiedEmailMiddleware` (`auth/email-verification.md`).
- **The rule for signing in as another user is strict,** and read-only unless more is needed (`auth/signing-in-as-another-user.md`).
- **A `GET` changes nothing.** Anything that writes is a `POST`, `PUT`, `PATCH` or `DELETE` (`session/csrf.md`).
- **A route a browser sends changes to is in the web group, with its CSRF check.** A server-rendered form holds `this.csrfInputField()`; browser code calls through `VoltisClient`, which sends `X-CSRF-Token` (`session/csrf.md`, `views/forms.md`, `frontend/client.md`).
- **A route another program calls is outside the web group,** in the API group, with no session (`session/csrf.md`).
- **A link that must not be changed,** such as an unsubscribe or download link, is made with `signedRoute()` or `temporarySignedRoute()`, and its route has `ValidateSignatureMiddleware` (`core-concepts/signed-urls.md`).
- **`config/cors.ts` lists only the app's real origins** (`core-concepts/http/cors.md`).

## Input

- **Every input is validated by a request class** (`bun voltis create:request`, then `await context.request.validate(StoreOrderRequest)`), and only the validated payload is passed on. A raw body is never spread into a row (`validation/form-requests.md`).
- **JSON the app parses itself goes through `PrototypeSafeJson.parse()`,** not `JSON.parse` (`utilities/prototype-safe-json.md`).
- **No SQL is built from strings.** Use the query builder, or the `sql` tag, which binds every value it holds as a parameter. A column name chosen by a visitor is picked from a fixed list and passed through `identifier()`. `unsafeRaw()` never holds a value (`database/tagged-templates.md`, `database/running-queries.md`).

## Output

- **A response sends a resource, never a row or an entity handed to `response.json()`.** A row carries every column, the password hash included; a resource names each field it sends (`core-concepts/http/resources.md`).
- **A view escapes every value for you.** `raw()` is only for HTML the app wrote itself; HTML a visitor wrote goes through `this.sanitise()` (`views/escaping.md`, `views/sanitising-html.md`).
- **A Vue page shows a visitor's HTML with `v-html` only after the server cleaned it** with `HtmlSanitiser`, and binds a visitor's address to `:href` only once it is known to start with `http:` or `https:` (`frontend/building-with-vue.md`).
- **An error answer says what was wrong with the request, and nothing about the server.** Detail for the log stays in the exception's message, behind a `clientMessage` (`core-concepts/exceptions.md`).
- **`public/` is the only folder a browser can read.** Put nothing there that is not meant for every visitor (`core-concepts/http/static-files.md`).
- **Links and redirects are built from `app.url` and named routes,** never from the request's `Host` header (`core-concepts/url-generation.md`).

## Data and logs

- **Users' passwords go through the Auth module** (`Auth.createUser()`, `Passwords`). Any other secret the app checks later is stored with `Hash.make()` and checked with `Hash.verify()`. Never a hash or a comparison written by hand (`auth/passwords.md`, `hashing/passwords.md`).
- **Data encrypted at rest uses `Lockbox` or an encrypted column,** never a cipher of the app's own (`encryption/lockbox.md`, `database/query-builder/encrypted-columns.md`).
- **Log masking stays on, and the app's own secret field names are added to `masking.fields.named`** in `config/logging.ts`. No secret is written into a log message, and an error class whose field holds a secret under an ordinary name uses `ErrorLogDetails.leaveOut()` (`logging/masking.md`).

## Before a deploy

- **`APP_ENV=production`, `APP_DEBUG=false`, and `APP_URL` on an `https` address** (`deployment/config-and-env-in-production.md`).
- **HTTPS is served by a proxy in front of the app,** and the app listens only where that proxy reaches it (`deployment/https-and-tls.md`).
- **`TRUSTED_HOSTS` and `TRUSTED_PROXIES` are set** (`core-concepts/http/trusted-hosts.md`, `core-concepts/http/trusted-proxies.md`).
- **The session cookie's name starts with `__Host-`** (`session/security.md`).
- **The security headers and the content security policy are reviewed.** A policy with a nonce lets a page run only the scripts its own views wrote (`core-concepts/http/security-headers.md`).
- **Auth mail is sent by a queue worker,** so a request for a reset link takes the same time for every address (`auth/auth-mail.md`).
- **The database is reached over TLS that verifies the server,** `ssl: { mode: 'verify-full' }`, and the mail server with `MAIL_ENCRYPTION` set to `starttls` or `tls` (`database/tls.md`, `mail/going-to-production.md`).
- **No CDN rule caches routes in the web group,** which set a cookie or read the session (`core-concepts/http/caching.md`).
- **The session's idle and absolute lifetimes are chosen for the app** (`session/configuration.md`).

## What Voltis does not do yet

Rate limiting, API tokens, roles and policies, and two-factor sign-in are not built (`auth/not-here-yet.md`). Until rate limiting is, a public form that sends email or checks a password has a robot check (`auth/recipes.md`). Tell the user what is missing; do not add a package that replaces part of the framework without asking.

## Mistakes to avoid

- `context.response.json(order)` with a row or an entity, in place of `OrderResource.make(order)`.
- `raw(...)` around text a visitor wrote, wherever it was read from: a request, a database row, another service.
- `` db().unsafeRaw(`… ${value}`) ``, or a statement joined together from strings.
- A Vue router guard as a route's only protection.
- An exception message that names a setting, a table, a file or a library, shown to the client.
- An API key or a password in a log context under a name masking does not know, such as `value` or `key`.
- A secret added to `.env.example`, a `config/*.ts` file or a test fixture.

## Read next

- `../../docs/security/staying-secure.md`: the tips this checklist comes from, with every page they link.
- `../../docs/auth/security.md`: what the Auth module guarantees, and the risks it accepts.
- `../../docs/session/csrf.md`: the CSRF check, the token, and the routes it does not cover.
- `../../docs/deployment/config-and-env-in-production.md`: the deployment checklist.

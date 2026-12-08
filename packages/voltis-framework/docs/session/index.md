# Sessions

HTTP forgets a visitor between requests. A session remembers them: a value one request stores, such as the items in a basket or a notice for the next page, is there on the requests that follow. It also holds the user a visitor is signed in as, once the [Auth module](../auth/index.md) has signed them in.

A Voltis session lives in the database. The visitor's browser holds only an opaque ID, in an encrypted cookie, and the table holds only that ID's hash. Values are read and written through typed keys a module declares, never by string.

---

## At a glance

| You want to | Write |
|---|---|
| Declare the values a module keeps | `SessionSchema.define('cart', { coupon: SessionSchema.value<string>() })` |
| Store a value | `context.session.put(CartSession.coupon, 'SPRING')` |
| Read it back | `context.session.get(CartSession.coupon)`, typed `string \| undefined` |
| Keep a value for the next request only | `context.session.flash(NoticeSession.status, 'Saved')` |
| Send errors and input back to a form | `context.redirect.withErrors(errors).withInput(input).back()` |
| Give the session a new ID | `context.session.regenerate()` |
| List a user's signed-in devices | `await sessions.listForUser(userId)`, on an injected `SessionManager` |
| Sign one of their devices out | `await sessions.revokeForUser(userId, sessionId)` |
| Make a route's requests take turns | `.middleware(SessionLockMiddleware)` |
| Refuse a forged request | `VerifyCsrfTokenMiddleware`, which the web group already runs |
| Remove expired sessions by hand | `bun voltis session:prune` |

---

## A quick tour

Sessions are on in every new app. Create the table they are stored in, once per database:

```bash
bun voltis session:install-table
```

Every route in the web group has a session: the shared module puts `SessionMiddleware` first in `HttpGroup.Web`, then the CSRF check, then the loader of the signed-in user.

```typescript
// shared/SharedModule.ts (abridged)
public override middleware({ group }: MiddlewareRegistrationContext): void
{
    group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);
}
```

A module declares the values it keeps, in its `Interface/Session/` folder:

```typescript
// modules/Cart/Interface/Session/CartSession.ts
import { SessionSchema } from 'voltis/session';

export const CartSession = SessionSchema.define('cart', {
    coupon: SessionSchema.value<string>(),
});
```

A controller on a web route reads and writes them through `context.session`:

```typescript
// modules/Cart/Interface/Controllers/CouponController.ts
import { Controller, bindController } from 'voltis/http';
import type { Context, HttpResponse } from 'voltis/http';

import { CartSession } from '@modules/Cart/Interface/Session/CartSession';

export class CouponControllerDefinition extends Controller
{
    public async apply(context: Context): Promise<HttpResponse>
    {
        context.session.put(CartSession.coupon, 'SPRING');

        return context.response.json({ applied: true });
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ coupon: context.session.get(CartSession.coupon) ?? null });
    }
}

export const CouponController = bindController(CouponControllerDefinition);
```

The first `put()` stores the session and sends its cookie. Every later request from that browser reads `SPRING` back.

---

## Inside and outside a request

- **Inside a request,** `context.session` is the request's own session, a `RequestSession`: its values, its flash data, its user and its device. It works on any route the session middleware runs on. See [Using the session](./using-the-session.md).
- **Outside a request,** `SessionManager` reaches the store: it lists a user's sessions, revokes them and prunes expired ones, from a job, a command or a controller. It cannot change a session's values. See [Managing sessions](./managing-sessions.md).

---

## What it guarantees

- **The ID is never stored.** The cookie holds a random 256-bit ID; the table holds only its hash. See [Security](./security.md#the-id-and-its-hash).
- **An ID the server did not issue is never adopted,** and the ID changes whenever the session's user does. See [Security](./security.md#session-fixation).
- **Expiry is decided by the server,** on every request, and the cookie never outlives the session. See [Security](./security.md#expiry).
- **The cookie is always encrypted and `HttpOnly`.** The boot fails in any configuration that would send it plain. See [Security](./security.md#the-cookie).
- **A page for one visitor is never stored by a shared cache.** Every response is private unless your code declares it public, and one that sets a cookie, used the session, carries the session's CSRF token or loaded the signed-in user can never be made public. See [Caching](../core-concepts/http/caching.md#a-response-for-one-visitor-is-never-shared).
- **A request that can change something is accepted only from the application's own pages,** carrying the session's CSRF token. See [CSRF protection](./csrf.md).
- **A session is saved once per request,** as the response is finalised, on the error path too, and never inside a database transaction. See [Storage and saving](./storage-and-saving.md).
- **Two requests in parallel keep each other's changes** when they change different values. See [Concurrency and the lock](./concurrency-and-the-lock.md).
- **A revoked session stops working on its next request,** even one already running. See [Managing sessions](./managing-sessions.md#revoking).

---

## Where the files live

```tree
modules/Cart/
  Interface/
    Session/
      CartSession.ts       ← the values this module keeps in the session
shared/
  Interface/
    Session/
      NoticeSession.ts     ← values several modules read, such as a flashed notice
config/
  session.ts               ← every session setting, written out
```

`voltis/session` exports `SessionSchema`, its middleware (`SessionMiddleware`, `SessionLockMiddleware` and `VerifyCsrfTokenMiddleware`), `SessionManager`, the session's events, its errors and the types they are written against.

---

## What it is not yet

- **Not for a front end on another origin.** The CSRF middleware lets only the application's own pages change something, so a front end served from a sibling subdomain or another site cannot. *Not yet implemented.* See [CSRF protection](./csrf.md#a-front-end-on-another-origin).
- **Database-backed only.** A Redis store is *Not yet implemented*.
- **No testing helper.** A helper that gives an application's tests a session is *Coming soon*. See [Testing](./testing.md).

---

## Reading order

1. [Using the session](./using-the-session.md) — `context.session`, reading and writing values, what a value may hold, and when the session closes.
2. [Session schemas](./schemas.md) — declaring a module's values, stored keys, and changing a value's shape across a deploy.
3. [Flash data and redirects](./flash-data-and-redirects.md) — values for the next request, and sending errors and input back to a form.
4. [Users and devices](./users-and-devices.md) — a session's id, user and device, a "your devices" page, and user binding.
5. [Managing sessions](./managing-sessions.md) — `SessionManager`: listing, revoking and pruning outside a request.
6. [Storage and saving](./storage-and-saving.md) — the table, the one save per request, and what a save does when requests overlap.
7. [Concurrency and the lock](./concurrency-and-the-lock.md) — `SessionLockMiddleware`, for a route whose requests must take turns.
8. [Security](./security.md) — what the session defends against, and what it does not do.
9. [CSRF protection](./csrf.md) — the check on every request that can change something, and the session's token.
10. [Session events](./events.md) — the events the session dispatches, and listening to them.
11. [Configuration](./configuration.md) — every setting in `config/session.ts`, and the boot's checks.
12. [Commands and pruning](./commands-and-pruning.md) — `session:install-table`, `session:prune`, `session:revoke` and the scheduled prune.
13. [Testing](./testing.md) — testing code that uses the session, today.
14. [Errors](./errors.md) — the `SessionError` family and what each error means.

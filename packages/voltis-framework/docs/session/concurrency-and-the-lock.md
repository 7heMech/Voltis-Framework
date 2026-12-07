# Concurrency and the lock

A browser can send several requests of one session at once: two tabs, a page and its scripts, a double-clicked button. Most of the time that needs nothing from you, because a session's save [merges by key](./storage-and-saving.md#the-save-merges-by-key): two requests that change different values both keep their changes.

The lock is for the routes where that is not enough.

---

## When a route needs the lock

A route that **reads a value and writes it back** can lose an update when two of its requests overlap:

```typescript
// Illustrative — CartSession is a schema of your own
const items = context.session.get(CartSession.items) ?? [];

context.session.put(CartSession.items, [...items, newItem]);
```

Two requests read the same list, each adds its own item, and the later save writes over the earlier one: one item is lost. With the lock, the second request waits for the first to finish, then reads the list the first one saved.

Routes that only read, or that set a value without reading it first, never need the lock.

---

## Adding it to a route

`SessionLockMiddleware` goes after `SessionMiddleware`, on the routes that need it:

```typescript
// Illustrative — a route file's registration function, inside the web group
router.post('/cart/items', CartController.add).middleware(SessionLockMiddleware);
```

On a route outside a group that starts the session, name the session's middleware first, then the CSRF check, then the lock, so a forged request is refused before it waits for the lock:

```typescript
// Illustrative
router.post('/cart/items', CartController.add).middleware(SessionMiddleware, VerifyCsrfTokenMiddleware, SessionLockMiddleware);
```

On a request with no session started, such as a route where the lock runs before the session middleware, it throws `SessionNotStartedError`.

---

## How it behaves

- **A request takes the session's lock before its handler runs,** then reloads the session's values from the store, so it works on what the last holder saved. Any change an earlier middleware made in the same request is kept on top.
- **A request that finds the lock held waits,** in pauses that grow from 25 milliseconds to 250, for up to `session.lock.wait` (ten seconds by default). A request aborted while it waits gives up at its next try.
- **A wait that runs out is answered `503 Service Unavailable` with `Retry-After: 1`,** through a `ServiceUnavailableException`. `session.lock.wait` set to zero makes a request try once and never wait. A front end on another origin can read `Retry-After` only when `config/cors.ts` lists it in `exposedHeaders` ([CORS and sessions](../core-concepts/http/cors.md#cors-and-sessions)); one on the API's own origin reads it as it is.
- **The lock is released as the response is finalised,** on every path, an aborted request's included. Only the request that holds it can release it.
- **The lock is a lease of `session.lock.lease`** (thirty seconds by default), and is not renewed. A request that runs longer is no longer alone: another may take the lock once the lease has run out. When that happens, a warning is logged on the `Session` channel as the request releases the lock; raise the lease, or shorten what the route does while it holds the lock.
- **A request whose lock cannot be released,** such as when the database goes away, logs an error on the `Session` channel, and the session's requests wait until the lease runs out.

The lock passes a request through untouched, with nothing to wait for, when:

- **The session is not stored yet.** It has no row to lock, and a first write creates its row.
- **`session.enabled` is `false`.**

Taking the lock inside a database transaction is refused with a `SessionInTransactionError`, as every session write is ([Managing sessions](./managing-sessions.md#no-write-inside-a-database-transaction)). The lock middleware runs before your handler, so this happens only when a transaction is opened around it, such as by a middleware of your own.

---

## What it costs

A locked route serves one request of a session at a time, and each takes and releases the lock with a statement of its own. Other sessions are never held up: the lock is per session. Add the lock to the routes that read and write back, and leave it off the rest.

---

## Related

- [Storage and saving](./storage-and-saving.md) — the merge by key, and why most routes need no lock.
- [Configuration](./configuration.md#the-lock) — `session.lock.lease` and `session.lock.wait`.
- [Middleware](../core-concepts/middleware.md) — adding middleware to a route or a group.
- [Errors](./errors.md) — `SessionNotStartedError` and `SessionInTransactionError`.
- [CORS and sessions](../core-concepts/http/cors.md#cors-and-sessions) — exposing `Retry-After` to a front end on another origin.

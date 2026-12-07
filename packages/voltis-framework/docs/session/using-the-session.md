# Using the session

`context.session` is the request's own session. Every read and write goes through a typed key from a [session schema](./schemas.md), so a value comes back with the type it was declared with.

```typescript
// Illustrative — CartSession is a schema of your own, on a route with a session
const session = context.session;

session.put(CartSession.coupon, 'SPRING');
const coupon = session.get(CartSession.coupon);   // string | undefined
```

---

## Where `context.session` works

On every route the session middleware runs on. In a new app that is every route in `HttpGroup.Web`, since the shared module puts `SessionMiddleware` first in that group. A route outside the group gets a session by naming the middleware itself:

```typescript
// Illustrative — a route file's registration function
router.get('/basket', BasketController.show).middleware(SessionMiddleware);
```

A route outside the group that can change something names the CSRF check too, after the session's middleware, or the server warns about it as it starts ([CSRF protection](./csrf.md)):

```typescript
// Illustrative — a route file's registration function
router.post('/basket/items', BasketController.add).middleware(SessionMiddleware, VerifyCsrfTokenMiddleware);
```

`context.session` throws `SessionNotStartedError` where no session was started, and its `reason` says why:

- `no-session-middleware`: the route has no session middleware.
- `sessions-disabled`: `session.enabled` is `false` in `config/session.ts`.

`context.session` is HTTP-only. A job, a command or a listener has no request, and so no `context.session`: code there reaches the store through [`SessionManager`](./managing-sessions.md).

---

## Reading and writing

| Method | What it does |
|---|---|
| `get(key)` | The value under `key`, or `undefined` when the session holds none |
| `has(key)` | Whether the session holds a value under `key` |
| `put(key, value)` | Stores `value` under `key` |
| `forget(key)` | Removes the value under `key` |
| `pull(key)` | Reads the value under `key` and removes it |
| `all()` | Every value your code stored, by stored key, such as `cart.coupon` |
| `flush()` | Removes every value your code stored |

```typescript
// Illustrative — in a controller action on a route with a session
const session = context.session;

if (session.has(CartSession.items) === false)
{
    session.put(CartSession.items, []);
}

const items = session.get(CartSession.items) ?? [];

session.put(CartSession.items, [...items, { sku: 'MUG-01', quantity: 1 }]);
session.forget(CartSession.coupon);
```

`get()` returns a frozen value. To change one, build a new value and `put()` it, as above.

`all()` and `flush()` cover only the values your code stored. The session's own bookkeeping, such as its CSRF token and the record of what was flashed, is kept apart and is never in `all()`.

Flash data, which lasts one more request, is on [Flash data and redirects](./flash-data-and-redirects.md).

---

## A session is stored by its first write

A visitor who has no session gets an empty one. Reading it costs nothing: no query is run and no cookie is sent. The session is stored, and its cookie sent, by the first request that writes to it: a `put()`, a `flash()`, a flash redirect helper, `csrfToken()` or `attachUser()`.

So a visitor who only reads pages never has a session row, and a page that only reads the session sends no cookie.

---

## What a value may hold

A session holds plain data:

- `null`, booleans, finite numbers and strings;
- arrays and plain objects of those, nested;
- the temporal values from `voltis/datetime`: `Instant`, `LocalDate`, `LocalDateTime` and `LocalTime`, which are stored as text and come back as themselves.

Anything else is refused at the call, before anything is stored, with a `SessionValueError` naming the key, where in the value, and why:

```typescript
// Illustrative
session.put(CartSession.items, [{ sku: 'MUG-01', addedAt: new Date() }]);
// SessionValueError: A session cannot store cart.items[0].addedAt: it is a Date,
// which would come back as text.
```

What is refused, and why:

- **`undefined`**, `NaN` and the infinities, a `bigint`, a symbol or a function: JSON has no form for them.
- **A `Date`, a `Map` or a `Set`, and any class instance,** a `ZonedDateTime` or a `Duration` among them: each would come back as something else. Store plain data, such as a value object's own value, and rebuild the object where you read it.
- **A row or an entity the ORM handed out,** at any depth: store its id instead.
- **An array with holes or with properties of its own,** an object with a getter or a symbol key, and a value that refers back to itself: JSON would drop or change them.
- **A NUL character or half of a UTF-16 surrogate pair** in any string, and a key named `__proto__`: the database refuses the first two in a document, and the third is a prototype-pollution vector.

Two changes a value can show on the way back are harmless, and allowed: `-0` comes back as `0`, and an object's keys come back in sorted order.

The rules are the framework's plain-data rules, which job payloads and queued events follow too: see [PlainDataCodec](../utilities/plain-data-codec.md).

A stored value that can no longer be read, such as one edited by hand in the table, reads as `undefined`, and the session logs it once on the `Session` channel. A handler never meets an error from `get()`.

---

## The session closes as the response is finalised

A session is saved once per request, as the response's headers are about to be sent, and its cookie goes with them. After that, every member of `context.session` throws `SessionClosedError`, naming the member, since nothing read or written then could be saved.

This matters in two places:

- **A streamed response or an event stream.** Its producer runs after the headers have gone. Read what the stream needs from the session in the handler, before you return the response:

    ```typescript
    // Illustrative — in a controller action on a route with a session
    const userId = context.session.userId;   // read now, while the session is open

    return context.response.eventStream(async (stream) =>
    {
        await stream.send({ userId: userId }, { event: 'welcome' });
        stream.close();
    });
    ```

- **Work that outlives the request,** such as a promise left running after the handler returned. Hand it the values it needs, never the session.

---

## Related

- [Session schemas](./schemas.md) — declaring the typed keys every read and write goes through.
- [Flash data and redirects](./flash-data-and-redirects.md) — values that last one more request.
- [Storage and saving](./storage-and-saving.md) — when and how the session is saved.
- [Users and devices](./users-and-devices.md) — the session's id, user, instants and device.
- [PlainDataCodec](../utilities/plain-data-codec.md) — the plain-data rules a session value follows.
- [Context](../core-concepts/http/context.md#the-session) — `context.session` beside the rest of the request's context.

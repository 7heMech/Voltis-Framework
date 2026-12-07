# How a session is stored and saved

A session lives in one row of a table in your database. This page covers that table, when a request's changes are written to it, and what happens when requests of one session overlap.

---

## The table

`bun voltis session:install-table` creates it ([Commands and pruning](./commands-and-pruning.md#sessioninstall-table)). With the shipped settings it is:

| Column | Holds |
|---|---|
| `id` | The session's own id, a uuid: `session.id` |
| `token_hash` | The SHA-512 hash of the ID in the visitor's cookie, under a unique index |
| `user_id` | The session's user, a `bigint` or a `uuid` by `session.userIdType`, or NULL |
| `payload` | The session's values, as a `jsonb` document |
| `ip_address`, `user_agent` | The client of the last request that wrote to the session |
| `created_at`, `last_activity_at`, `expires_at` | When it started, when its activity was last written, and its absolute deadline |
| `lock_owner`, `locked_until` | The lease of a request holding the session's lock |

**The ID itself is never stored.** The cookie holds a random 256-bit ID, and a request finds its session by hashing the cookie's ID and looking the hash up. Someone who reads the table, or a backup of it, learns no ID a browser could present.

The table belongs to the session. Change it only through the install command, and read it through `SessionManager`, never with queries of your own: its columns can change between releases.

---

## One save per request

A request's changes are held in memory, and written once, as the HTTP kernel finalises the response:

- **On every path the kernel answers once the session has started.** A handler that throws after writing to the session still saves, and the error response carries the session's cookie. So does a middleware after the session's that answers without calling the handler, and a streamed response.
- **Outside every transaction.** By the time the response is finalised, every `transactional()` has returned, so a transaction your code rolled back never rolls the session back with it.
- **In one statement.** Creating the session is an INSERT, and every later save an UPDATE. Invalidating a session and writing to a new one in the same request is a DELETE and then an INSERT.

`regenerate()`, `invalidate()`, `attachUser()` and `detachUser()` change nothing on their own: they mark the session, and the one save applies what they asked for. So does `put()`. Only `revokeOthers()` writes at once, since it deletes other sessions.

The session closes once it is saved: see [The session closes as the response is finalised](./using-the-session.md#the-session-closes-as-the-response-is-finalised).

---

## The save merges by key

A save writes only what the request changed: it removes the keys the request removed, and sets the keys the request set, leaving every other value as the row holds it.

So two requests of one session that run at once, and change different values, both keep their changes. A request that adds an item to the basket and another that dismisses a notice, from two tabs at once, never lose each other's work.

Two requests that change the same value at once are another matter: the later save wins. When a route reads a value and writes it back, such as a counter or a list it appends to, two requests at once can each write over the other's. Give that route the session's lock: see [Concurrency and the lock](./concurrency-and-the-lock.md).

That is also why the session has no `increment()`: a counter written by a merge would lose an update whenever two requests overlap.

---

## Every write is fenced

Every write a request makes is made only if the session's row still holds the ID the request loaded it by. When it does not, because the ID rotated or the session was revoked while the request ran, the request is **superseded**: it writes nothing, sends no session cookie, and dispatches no event.

This is what stops someone holding a session's old ID from writing into it after a user was attached to it, through a request they started earlier. It costs the overlapping request its own changes: a request that overlaps a sign-in, from another tab, loses what it wrote. A superseded save is logged at debug level on the `Session` channel, since it is ordinary.

It is also what makes revoking final: a request of a revoked session that is still running cannot store the session again.

One write is not fenced: a sign-out's delete, made by `invalidate()`. It deletes the row by its id alone, so it ends the session even when another request gave the session a new ID meanwhile. A session the [Auth module](../auth/signing-in-and-out.md#why-a-session-was-signed-out) ends because it is out of date, after a password reset or a change of address made elsewhere, is deleted only if no other request has replaced it or holds its lock meanwhile, so that sign-out never undoes another request's sign-in.

---

## The activity write

A request that changed nothing still writes once in a while, so the session's idle timeout counts from when it was last used: `last_activity_at`, with the request's IP address and user agent, is written when the stored value is older than `session.activityRenewalInterval`, a minute by default.

This is the one write a request that changed nothing can make. It is fenced like every other, and a session idle for longer than `session.idleTimeout` no longer loads. The renewal interval must be shorter than the idle timeout, or a session in use would expire; the boot checks it.

---

## When a save does not happen

- **An aborted request saves nothing.** When the client disconnects, or the server begins to drain and the handler stops on the request's signal, the session's changes are dropped and only a lock the request held is released. A rotation is never written for a browser that will not receive the cookie that goes with it.
- **A save that fails** is logged on the `HTTP` channel and sends no session cookie. On a request that had completed, the response becomes a `500`: the visitor's change was not kept, so the response must not say it was. On a request that had already failed, its error response stands.
- **A store that cannot be read** when the session is loaded, such as a database that is down, fails the request with a `500`. It never reads as "no session", which would sign every visitor out and start new sessions over the old ones.
- **A row that cannot be read,** such as one edited by hand to hold a value outside its column's domain, reads as no session, and is logged as a warning on the `Session` channel.

---

## Related

- [Concurrency and the lock](./concurrency-and-the-lock.md) — for a route whose requests of one session must take turns.
- [Security](./security.md) — the ID and its hash, expiry, and the cookie.
- [Using the session](./using-the-session.md) — what a value may hold, and when the session closes.
- [Commands and pruning](./commands-and-pruning.md) — installing the table, and pruning expired rows.
- [Request lifecycle](../architecture/request-lifecycle.md) — where finalising the response sits in a request.
- [Transactions](../database/transactions.md) — the transactions a session save always stands outside.

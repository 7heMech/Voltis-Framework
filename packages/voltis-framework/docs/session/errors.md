# Errors

Every error the session throws extends **`SessionError`**, a module-level base that extends `Error` directly: each is a mechanism failure, such as a setting it cannot use, a value it cannot store, or a table it cannot find, rather than a business rule. Every class has a stable `code` and a `displayName`, takes an optional `{ cause }`, and is exported from `voltis/session`.

Messages name settings, keys and kinds of value, never a session's ID, its hash, or a value stored in it.

Map the whole family with `{ exceptions: [SessionError], handler }`. With no mapping of your own, the default exception handler answers each one thrown in a request with a `500`, and an error at boot fails the boot.

---

## Refused at boot

### `SessionConfigMissingError`

| | |
|---|---|
| `code` | `"session-config-missing"` |
| Fields | `missingKey: string` |
| Fires when | `session.driver` or `session.cookie.name` is not set, which means `config/session.ts` is missing |

Copy `config/session.ts` from a new app's template into your app's `config/` directory.

### `SessionConfigInvalidError`

| | |
|---|---|
| `code` | `"session-config-invalid"` |
| Fields | `configKeyPath: string` — the setting at fault, such as `session.idleTimeout` or `http.cookies.encrypt` |
| Fires when | A setting is present but outside its domain, or the boot finds the session cannot run as configured |

```
Session config value 'session.cookie.sameSite' is invalid: must be 'lax' or 'strict'. 'none' is not offered for the session cookie. Fix it in your app's config and reboot.
```

[Configuration](./configuration.md#what-the-boot-checks) lists every check.

### `SessionSchemaError`

| | |
|---|---|
| `code` | `"session-schema-invalid"` |
| Fields | `namespace: string` |
| Fires when | `SessionSchema.define()` is given a namespace or a stored name that is not a plain name, or two entries that would be stored under one key |

It is thrown as the schema's file loads, so it fails the boot.

```
The session schema 'cart' cannot be declared: the entries 'items' and 'lines' would both be stored under 'cart.items'.
```

---

## Refused in a request

### `SessionNotStartedError`

| | |
|---|---|
| `code` | `"session-not-started"` |
| Fields | `reason: 'sessions-disabled' \| 'no-session-middleware'` |
| Fires when | `context.session` or a flash redirect helper is used on a request with no session: sessions are off, or the route has no session middleware. `SessionLockMiddleware` throws it too, with sessions on, when it runs on a request the session middleware has not started |

Give the route, or a group it is in, `SessionMiddleware`, and put `SessionLockMiddleware` after it.

### `SessionClosedError`

| | |
|---|---|
| `code` | `"session-closed"` |
| Fields | `member: string` — the member used, such as `put()` |
| Fires when | The session is used after its response was finalised: from a stream's producer, from work that outlived the request, or from a listener of a session event |

Read what a stream needs from the session before the stream starts ([Using the session](./using-the-session.md#the-session-closes-as-the-response-is-finalised)).

### `SessionValueError`

| | |
|---|---|
| `code` | `"session-value-invalid"` |
| Fields | `storedKey: string`, `path: string` — where in the value, `reason: string`, `description: string` |
| Fires when | `put()`, `flash()` or a flash redirect helper is given a value that is not plain data |

```
A session cannot store cart.items[0].addedAt: it is a Date, which would come back as text.
```

`reason` is a [`PlainDataCodec` refusal reason](../utilities/plain-data-codec.md#refusal-reasons), such as `date` or `class-instance`. [What a value may hold](./using-the-session.md#what-a-value-may-hold) lists the rules.

### `SessionReservedKeyError`

| | |
|---|---|
| `code` | `"session-key-reserved"` |
| Fields | `storedKey: string` |
| Fires when | `context.session` is handed a key whose stored name begins with `$`, which names one of the framework's own values, such as the CSRF token. A key `SessionSchema.define()` makes never has one, so this is a key built by hand |

```
The session key '$basket' cannot be used: a stored key that begins with '$' names one of the framework's own values. Declare the values a module keeps with SessionSchema.define(), and use the keys it hands back.
```

### `SessionUserIdError`

| | |
|---|---|
| `code` | `"session-user-id-invalid"` |
| Fields | `expectedType: 'bigint' \| 'uuid'`, `receivedKind: string` — what was given, by kind, never its value |
| Fires when | `attachUser()`, or a `SessionManager` method that takes a user id, is given an id `session.userIdType` cannot hold |

```
A session was given a string as a user id, but session.userIdType is 'bigint': the id must be an integer no larger than Number.MAX_SAFE_INTEGER.
```

### `SessionUserNotAttachedError`

| | |
|---|---|
| `code` | `"session-user-not-attached"` |
| Fields | None |
| Fires when | `session.revokeOthers()` is called on a session with no user |

### `SessionInTransactionError`

| | |
|---|---|
| `code` | `"session-in-transaction"` |
| Fields | `operation: string` — what was attempted, `placement: string` — what the database reported about the transactions around the call |
| Fires when | A revocation, a prune, `revokeOthers()` or the session's lock runs inside a database transaction, on any connection |

```
Cannot revoke a user's sessions inside a database transaction (the database reports 'joinable'). A session write stands on its own: it never rolls back with a transaction around it. Call it after the commit, from afterCommit().
```

[Managing sessions](./managing-sessions.md#no-write-inside-a-database-transaction) explains why, and shows the `afterCommit()` pattern. Inside a `transactional()`, an `afterCommit()` callback runs only when a `commit()` inside the transaction takes it, and is dropped otherwise: put a write that follows the whole transaction in `transactional()`'s own `afterCommit` option ([The application layer — `afterCommit`](../core-concepts/application-layer.md#aftercommit)).

---

## The table

### `SessionTableMissingError`

| | |
|---|---|
| `code` | `"session-table-missing"` |
| Fields | `tableName: string` |
| Fires when | A statement needs the session table and it does not exist |

```
The session table 'sessions' does not exist. Create it with 'bun voltis session:install-table', or set session.enabled to false if this app keeps no sessions.
```

### `SessionTableMismatchError`

| | |
|---|---|
| `code` | `"session-table-mismatch"` |
| Fields | `schemaName: string`, `tableName: string`, `relationKind: string` (`table`, or `view`, `sequence` and the like), `missingColumns: readonly string[]`, `userIdColumnType: string \| null` — the type the table's `user_id` column has, or `null` when it is missing or the relation is not a table |
| Fires when | The session table's name reaches, on the connection's search path, a table of another shape (columns missing, or a `user_id` of another type) or a relation that is not a table. Met by `session:install-table`, which changes nothing |

```
The session cannot use 'public.sessions', which its table name 'sessions' reaches on the search path: it is not in the shape the session needs, since its user_id column has the type 'uuid', where the setting session.userIdType asks for 'bigint'. Nothing was changed. Bring the table back to that shape, which 'bun voltis session:install-table --print' shows, give the session another table with the setting session.table, or drop 'public.sessions' and run 'bun voltis session:install-table' again, which signs every visitor out. Or change session.userIdType to match the table.
```

Nothing is changed. The message names the table with the schema it was found in, so a `drop` it advises reaches that table and no other, and says why nothing is created when that schema is not the one an install creates tables in.

---

## Errors other modules raise for sessions

| Error | From | When | Answered with |
|---|---|---|---|
| `ServiceUnavailableException` | `voltis/http` | A request waited longer than `session.lock.wait` for a session's lock | `503`, with `Retry-After: 1` |
| [`FrameworkEventDispatchError`](../events/errors.md#frameworkeventdispatcherror) | `voltis/events` | Application code dispatched a session event, or any framework event | `500` |

A context built by hand, such as in a test that creates its own HTTP kernel without the session's wiring, throws an error of the HTTP module's own from `context.session`, coded `http-session-unavailable`. An application booted the usual way never meets it.

---

## Codes

| Code | Error |
|---|---|
| `session-config-missing` | `SessionConfigMissingError` |
| `session-config-invalid` | `SessionConfigInvalidError` |
| `session-schema-invalid` | `SessionSchemaError` |
| `session-not-started` | `SessionNotStartedError` |
| `session-closed` | `SessionClosedError` |
| `session-value-invalid` | `SessionValueError` |
| `session-key-reserved` | `SessionReservedKeyError` |
| `session-user-id-invalid` | `SessionUserIdError` |
| `session-user-not-attached` | `SessionUserNotAttachedError` |
| `session-in-transaction` | `SessionInTransactionError` |
| `session-table-missing` | `SessionTableMissingError` |
| `session-table-mismatch` | `SessionTableMismatchError` |

---

## Related

- [Exception handling](../core-concepts/exception-handling.md) — mapping an error family to a handler of your own.
- [Configuration](./configuration.md) — every setting the boot errors name.
- [Using the session](./using-the-session.md) — the members whose refusals are listed here.
- [Managing sessions](./managing-sessions.md) — the transaction rule behind `SessionInTransactionError`.
- [Events — Errors](../events/errors.md) — the errors of the event system the session's events go through.

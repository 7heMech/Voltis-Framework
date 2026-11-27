# Commands and pruning

The session ships commands to create its table, to remove expired sessions, and to sign users out. Each works with `session.enabled` off too, on a table that exists.

---

## `session:install-table`

Creates the table sessions are stored in, on the connection and with the name `config/session.ts` gives:

```bash
bun voltis session:install-table
```

```
Created the session table 'public.sessions'.
```

It creates the table in the first schema the connection's [`searchPath`](../database/connections.md#searchpath) names, `public` with the shipped config, and names it with that schema. Every statement the session store runs names the table without a schema, so Postgres finds it by looking through that same list. It is safe to run again. On a table that is already installed it changes nothing:

```
The session table 'public.sessions' is already installed.
```

A table already installed in a later schema on the search path is left alone, with no statement run for it: a new, empty table in the first schema would be found ahead of it.

When the first schema does not exist, or the connection's role may not use it, Postgres would pass over it and create the table in the next schema on the list, so the command is refused with [`SearchPathSchemaMissingError`](../database/errors.md#searchpathschemamissingerror) instead, and nothing is created. A list naming nothing but `$user`, with no such schema, is refused with [`NoCreationSchemaError`](../database/errors.md#nocreationschemaerror).

`--print` shows the SQL instead of running it, for a migration of your own or a review. With the shipped settings:

```bash
bun voltis session:install-table --print
```

```sql
create table if not exists "sessions" (
    "id" uuid primary key,
    "token_hash" text not null,
    "user_id" bigint,
    "payload" jsonb not null,
    "ip_address" text,
    "user_agent" text,
    "created_at" timestamptz(3) not null,
    "last_activity_at" timestamptz(3) not null,
    "expires_at" timestamptz(3) not null,
    "lock_owner" uuid,
    "locked_until" timestamptz(3)
);
create unique index if not exists "sessions_token_hash_idx" on "sessions" ("token_hash");
create index if not exists "sessions_user_id_idx" on "sessions" ("user_id");
create index if not exists "sessions_expires_at_idx" on "sessions" ("expires_at");
create index if not exists "sessions_last_activity_at_idx" on "sessions" ("last_activity_at");
```

`user_id` is a `uuid` column when `session.userIdType` is `'uuid'`.

**A table of another shape is refused, and left as it is.** When the session table's name reaches, on the search path, a table that lacks a column the session writes, or whose `user_id` column is not of the type `session.userIdType` asks for, or a view or other relation that is not a table, the command fails with a [`SessionTableMismatchError`](./errors.md#sessiontablemismatcherror) naming it with its schema and what differs. Point `session.table` at another name, bring the table back to the shape `--print` shows, or drop the table the message names and install it again.

**Until migrations exist, a changed table is dropped and installed again.** That deletes every session, so it signs every visitor out, and loses nothing else: a session holds nothing a visitor cannot make again by signing in.

---

## `session:prune`

Deletes the sessions past their absolute deadline or unused for longer than `session.idleTimeout`, a chunk at a time:

```bash
bun voltis session:prune
```

```
Deleted 214 expired session(s).
```

```
There were no expired sessions to delete.
```

An expired session never loads, whether or not it has been pruned, so pruning only frees space. The framework prunes hourly on its own where it can (below); run this by hand, or from cron where it cannot.

---

## `session:revoke`

Signs users out, by deleting their sessions. Each signed-out browser starts its next request as a guest.

```bash
bun voltis session:revoke --user=42
```

```
Revoked 3 session(s) of user '42'.
```

| Option | What it does |
|---|---|
| `--user=<id>` | Signs one user out, on every device. Digits are read as a number, which a `bigint` user id is; anything else as text, which a `uuid` is, in either case |
| `--everyone` | Signs out every user and guest: deletes every session in the store |
| `--force` | With `--everyone`, skips the confirmation |

`--everyone` asks first, at an interactive terminal:

```
Delete EVERY session in the store? Every user and every guest will be signed out, on every device.
```

Where nobody can answer, such as in a deploy script, it needs `--force`, and refuses without it. Each revocation dispatches a `SessionsRevokedEvent`, when it deleted any session ([Session events](./events.md#sessionsrevokedevent)).

Exit codes:

| Outcome | Exit code |
|---|---|
| Sessions revoked, or none to revoke (`User '42' had no sessions to revoke.`) | `0` |
| Neither `--user` nor `--everyone`, or both | `2` |
| A user id the column cannot hold, such as `--user=abc` for a `bigint` column | `2` |
| `--everyone` with nobody to ask and no `--force`, or the confirmation declined | `1` |

A user id the column cannot hold is named in the message:

```
'abc' is not a user id sessions can hold: session.userIdType is 'bigint', which takes a whole number no larger than 9007199254740991.
```

Everything the command echoes from outside the process, such as the user id given, is made safe for the terminal before it is printed.

---

## The scheduled prune

The framework prunes expired sessions itself, with a job of its own, `PruneExpiredSessionsJob`, scheduled every hour, on the hour in UTC. It needs a queue worker to run it, so it is scheduled only when:

- sessions are on (`session.enabled`);
- the queue connection `session.prune.queueConnection` names, or the default one when it is `null`, has the `database` driver.

However many workers serve that connection, one of them runs each hour's prune. It goes on the reserved `voltis` queue, which every worker serves, so it needs no `--queue` of its own. It has one attempt and a ten-minute timeout: what a failed or interrupted run leaves, the next run deletes.

`queue:stats` lists the entry on its connection with the app's own, and the queue's commands show its runs as `voltis:PruneExpiredSessionsJob (framework)` ([Inspecting the queue](../queue/inspecting-the-queue.md)).

**On a `sync` queue connection nothing is scheduled,** since there is no worker to run a schedule. Expired sessions still never load; run `session:prune` from cron to free the space:

```
0 * * * * cd /srv/app && bun voltis session:prune
```

---

## Related

- [Storage and saving](./storage-and-saving.md) — the table these commands install and prune.
- [Managing sessions](./managing-sessions.md) — `SessionManager`, the same operations from code.
- [Configuration](./configuration.md) — `session.table`, `session.userIdType` and `session.prune.queueConnection`.
- [Scheduling](../queue/scheduling.md) — how scheduled jobs run, the framework's included.
- [Console](../console/index.md) — running commands, and the framework's other commands.
- [Deployment](../deployment/config-and-env-in-production.md) — installing the table and running the prune in production.

# The mail history

The mail history is a table in the app's database with one row for each mail's outcome: sent, failed, or not known. It answers "did that mail go out?" long after the request that sent it has ended, for a support page, an audit or a report.

It is off until it is turned on, so mail works in an app with no database. To turn it on, set the variable and create the table:

```bash
MAIL_HISTORY_ENABLED=true
```

```bash
bun voltis mail:install-table
```

```
Created the mail history table 'public.mail_history'.
```

From then on, every mail the app sends or fails to send writes its row.

---

## What a row holds

| Column | What it holds |
|---|---|
| `id` | The row's own id, a `uuid` |
| `message_id` | The mail's `Message-ID`, such as `<a2505dfc-35cb-4b24-844f-8ded44b0c84c@example.com>`: the id `send()` resolves with and the mail's events carry |
| `mailer` | The mailer it went through, such as `smtp` |
| `status` | `sent`, `failed` or `outcome-unknown` |
| `mail_class` | The mail class's name, or `null` for an inline mail |
| `subject` | The subject, or `null` where it is not known ([below](#what-a-failed-row-leaves-out)) |
| `sender` | Who the mail was from, written as `Acme <hello@example.com>` or the address alone, or `null` where it is not known |
| `recipients` | Everyone it was addressed to, as JSON: `{ "to": [...], "cc": [...], "bcc": [...] }`, each entry an `{ "address", "name" }` pair |
| `attempts` | How many attempts it took: `1` for a `send()`, and the attempt number for a queued mail |
| `error` | Why it failed, in the error's own words cut short at 500 characters, or `null` for a sent mail |
| `recorded_at` | When the outcome was recorded |

The statuses:

| `status` | Means |
|---|---|
| `sent` | The mailer took the mail. For an SMTP mailer, the mail server accepted it |
| `failed` | The mail was not sent and will not be tried again |
| `outcome-unknown` | The queue worker sending the mail was lost while it was sending, or the attempt sending it passed its timeout, so the mail may have arrived. The row's `error` says which |

**No body is kept.** A mail's body holds what the app put in it for one reader: a password-reset link, a verification link, an order's details. A table of every body would be a store of working links and private text, read by anyone who can read the table. The row keeps only what tells you what became of the mail.

---

## When a row is written

- **Once for each outcome.** A `send()` writes its row when the mail server takes the mail, or when the mail fails, whether it failed as it was built or as it was handed on. A queued mail writes its row from the queue worker, when the mail is sent or once it will not be tried again. An attempt that will be tried again writes nothing.
- **Before the mail's event.** The row is written just before [`MailSentEvent` or `MailFailedEvent`](./events.md) is dispatched, so a listener that reads the table finds the row.
- **Never inside a database transaction.** A `send()` inside a transaction is refused before anything is written, and a queued mail's job runs on its own, so a row cannot roll back with someone else's work.
- **A row that cannot be written never fails the mail.** The failure is logged on the `Mail` channel at `error`, and the mail goes on as if the history were off:

  ```
  A mail's outcome could not be written to the mail history. The mail itself is not affected. If the table does not exist, create it with `bun voltis mail:install-table`.
  ```

  The record's context carries the mail's `messageId`, its `status`, the `table` and the database's error.

### One mail can have more than one row

A mail keeps one message id across all of its attempts, so `message_id` is not unique:

- **A failed mail sent again** with `queue:retry` writes a `failed` row and later a `sent` row.
- **A queued mail's failure can be reported twice,** when the worker reporting it is itself lost before it finishes, so the next worker reports it again.

Read the newest row for a message id as its latest outcome.

### What a failed row leaves out

**A queued mail's failure has no `subject`.** The queue keeps what was queued, the mail class and its props, and the failure is recorded from that, since the mail that failed may never have been built. For a mail class, `mail_class` names the mail in its place, and its `sender` is there only when the call named one with `from()`. A queued inline mail has no `mail_class`, and always has its `sender`, which was settled when it was queued.

A `send()` whose mail failed as it was built has no `subject` either. One the mailer could not hand on has both its subject and its sender.

---

## Installing the table

`bun voltis mail:install-table` creates the table and its indexes, on `message_id` and on `recorded_at`. It runs on the connection `mail.history.connection` names, the default one when it names none, and it runs whether or not the history is on, so the table can be made before the history is turned on.

**It creates the table in the first schema the connection's [`searchPath`](../database/connections.md#searchpath) names,** `public` with the shipped config, and the report names the table with that schema. Every statement the history runs names the table without a schema, so Postgres finds it through the same list.

**It is safe to run again.** On a table that is already installed it changes nothing, and says so:

```
The mail history table 'public.mail_history' is already installed.
```

Its statements run again, creating nothing that is there and adding an index that is missing. A table already installed in a later schema on the search path is left alone, with no statement run for it: a new, empty table in the first schema would be found ahead of it. The statements run as one, so a failure leaves nothing half made.

**`--print` shows the SQL instead of running it,** for a migration of your own or a review. With the shipped settings:

```bash
bun voltis mail:install-table --print
```

```sql
create table if not exists "mail_history" (
    "id" uuid primary key,
    "message_id" text not null,
    "mailer" text not null,
    "status" text not null,
    "mail_class" text,
    "subject" text,
    "sender" text,
    "recipients" jsonb not null,
    "attempts" integer not null,
    "error" text,
    "recorded_at" timestamptz(3) not null
);
create index if not exists "mail_history_message_id_idx" on "mail_history" ("message_id");
create index if not exists "mail_history_recorded_at_idx" on "mail_history" ("recorded_at");
```

### What it refuses

The command reads what the table's name reaches on the search path before it runs anything, and nothing is changed when it refuses:

- **A table of another shape, or a relation that is not a table,** such as an app's own `mail_history` table or a view of that name, is refused with [`MailHistoryTableMismatchError`](./errors.md#mailhistorytablemismatcherror), naming it with its schema and what is wrong. `create table if not exists` would otherwise keep it, and every row would fail to be written. Bring it back to the shape `--print` shows, give the history another name with `mail.history.table`, or drop the table the message names and install again, which loses its rows.
- **A first schema Postgres would pass over,** because no schema of that name exists or the connection's role may not use it, is refused with [`SearchPathSchemaMissingError`](../database/errors.md#searchpathschemamissingerror), rather than the table going to the next schema on the list.
- **A search path naming nothing but `$user`,** with no such schema, is refused with [`NoCreationSchemaError`](../database/errors.md#nocreationschemaerror).

### A missing table

The boot does not check the table, so it can be created while the app runs. Until it is, every row that cannot be written is logged, as above, and the mail is not affected. `mail:prune` and the hourly prune fail with [`MailHistoryTableMissingError`](./errors.md#mailhistorytablemissingerror). Install the table before turning the history on in production.

---

## Pruning old rows

A row is kept for `mail.history.retention`, 30 days as shipped. While the history is on, a framework job removes older rows once an hour, a chunk of 5,000 rows at a time.

- **It runs on a queue worker.** The job goes on the framework's own `voltis` queue, which every worker serves, on the queue connection `mail.history.prune.queueConnection` names, or the default one. However many workers serve that connection, one of them prunes each hour.
- **It is scheduled only when that queue connection uses the `database` driver.** A fresh app's queue connection is `sync`, which runs each job inside the code that queues it and has no worker to run a schedule, so there **nothing prunes the history, and nothing warns that it does not.** Run the prune yourself:

  ```bash
  bun voltis mail:prune
  ```

  ```
  Deleted 1240 old row(s) of the mail history.
  ```

  ```
  There were no old rows of the mail history to delete.
  ```

  By hand, or from a scheduler of the host's own, such as cron, once an hour.

- **It gets one attempt,** with a timeout of ten minutes. What one run leaves, the next deletes.

From the app's own code, an injected `MailManager` runs the same prune with `pruneHistory()`, which resolves with how many rows it deleted, and `keepsHistory` says whether the history is on.

---

## Settings

The `history` block of `config/mail.ts` ([Configuration — The mail history](./configuration.md#the-mail-history-history)):

| Setting | What it is | As shipped |
|---|---|---|
| `enabled` | Whether rows are written, through `MAIL_HISTORY_ENABLED` | `false` |
| `connection` | The database connection the table is on, a name from `config/database.ts`, or `null` for the default one | `null` |
| `table` | The table's name: letters, digits and underscores, starting with a letter or an underscore, and at most 47 bytes, so the indexes named after it fit in the 63 bytes Postgres keeps of a name | `'mail_history'` |
| `retention` | How old a row may get before the prune removes it: a `Duration` of a fixed length, longer than zero | 30 days |
| `prune.queueConnection` | The queue connection the hourly prune runs on, a name from `config/queue.ts`, or `null` for the default one | `null` |

Change `table` when the app already has a table called `mail_history`, and run `mail:install-table` again.

### What the boot checks

With the history on, the boot fails with a [`MailConfigInvalidError`](./errors.md#mailconfiginvaliderror) when the database connection it is kept on is not one `config/database.ts` declares, or when `config/database.ts` names no default connection and `mail.history.connection` names none either. The queue connection the prune runs on must be one `config/queue.ts` declares. The table itself is not checked.

---

## Reading the history

The table is an ordinary table of the app's database, so an app reads it with SQL. Voltis has no API of its own for reading it. A module that shows mail outcomes reads them through a read model, as any query does ([Module structure — Contracts belong to the Application layer](../architecture/module-structure.md#contracts-belong-to-the-application-layer)): a contract and a DTO in its Application layer, and the class that runs the SQL in its Infrastructure layer.

```typescript
// modules/Support/Application/DTOs/MailOutcomeDTO.ts
import type { Instant } from 'voltis/datetime';
import type { MailHistoryStatus } from 'voltis/mail';

export interface MailOutcomeDTO
{
    readonly status: MailHistoryStatus;
    readonly error: string | null;
    readonly recordedAt: Instant;
}
```

```typescript
// modules/Support/Application/Contracts/MailOutcomeReadModelInterface.ts
import type { MailOutcomeDTO } from '@modules/Support/Application/DTOs/MailOutcomeDTO';

export interface MailOutcomeReadModelInterface
{
    outcomesOf(messageId: string): Promise<readonly MailOutcomeDTO[]>;
}
```

```typescript
// modules/Support/Infrastructure/Persistence/MailOutcomeReadModel.ts
import { db } from 'voltis/database';
import type { Instant } from 'voltis/datetime';
import type { MailHistoryStatus } from 'voltis/mail';

import type { MailOutcomeReadModelInterface } from '@modules/Support/Application/Contracts/MailOutcomeReadModelInterface';
import type { MailOutcomeDTO } from '@modules/Support/Application/DTOs/MailOutcomeDTO';

type MailHistoryRow = {
    readonly status: MailHistoryStatus;
    readonly error: string | null;
    readonly recorded_at: Instant;
};

export class MailOutcomeReadModel implements MailOutcomeReadModelInterface
{
    public async outcomesOf(messageId: string): Promise<readonly MailOutcomeDTO[]>
    {
        const rows = await db().select<MailHistoryRow>(
            'select status, error, recorded_at from mail_history where message_id = $1 order by recorded_at desc',
            [messageId]
        );

        return rows.map((row) => ({ status: row.status, error: row.error, recordedAt: row.recorded_at }));
    }
}
```

The module's service provider binds the contract to the class, and a query handler asks for the contract ([Module structure — Where contracts are bound](../architecture/module-structure.md#where-contracts-are-bound)).

The message id is the one `send()` resolved with (`messageId` on what it returns) and the one [`MailSentEvent` and `MailFailedEvent`](./events.md) carry. `status` holds one of the values of `MailHistoryStatus`, a type exported from `voltis/mail`. When `mail.history.table` or `mail.history.connection` is changed, read the table it names, on the connection it names.

---

## Related

- [Events](./events.md) — `MailSentEvent` and `MailFailedEvent`, dispatched just after each row is written.
- [Queueing mail](./queueing-mail.md) — attempts, and the outcomes that are not known.
- [Configuration](./configuration.md) — the `history` block and every other setting.
- [Mail errors](./errors.md) — `MailHistoryTableMismatchError`, `MailHistoryTableMissingError` and the config errors.
- [Connections — `searchPath`](../database/connections.md#searchpath) — the schema the table is created in, and why.
- [Scheduling](../queue/scheduling.md) — how the framework's hourly jobs are queued, and the worker they need.

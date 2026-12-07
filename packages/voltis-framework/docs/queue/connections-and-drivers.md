# Connections and drivers

A **connection** is an entry under `queue.connections` in `config/queue.ts`. Each connection uses one **driver**, which decides how its jobs are stored and run:

- **`sync`** runs a job at once, inside the call that queues it, in the same process. It needs no worker and no tables.
- **`database`** stores a job in a Postgres table, where a [worker](./workers.md) takes it and runs it.

A job goes on the connection its call names, else the one its class names, else `queue.default`. This page covers the config file, the drivers, and the tables the `database` driver keeps.

---

## The config file

Every app ships `config/queue.ts`. A new app's file writes every setting out, with its default:

```typescript
import { env } from 'voltis/config';
import { Duration } from 'voltis/datetime';
import { Backoff, LeaseLost } from 'voltis/job';
import type { QueueConfigShape } from 'voltis/queue';

export const queueConfig: QueueConfigShape = {
    /**
     * The connection a job goes on when neither the call nor its class names
     * one. 'sync' runs a job at once, inside the process that queues it, so it
     * needs no worker and a slow job holds up its request. 'database' stores
     * it for a worker to run: `bun voltis queue:install-tables` creates the
     * tables.
     */
    default: env<string>('QUEUE_CONNECTION', 'sync'),

    connections: {
        sync: { driver: 'sync' },

        database: {
            driver: 'database',

            // The connection the tables are on: a name from config/database.ts.
            connection: 'primary',

            // Change a name if your app already has a table called that.
            tables: { jobs: 'jobs', failed: 'failed_jobs', finished: 'finished_jobs', schedules: 'job_schedules' },
        },
    },

    // The queue a job goes on when neither the call nor its class names one.
    // Any name but 'voltis', the queue the framework keeps for its own jobs.
    defaultQueue: 'default',

    /**
     * What a job gets when neither the call nor its class says otherwise.
     */
    jobs: {
        maxAttempts: 3,

        // How long one attempt may run. null means no limit.
        timeout: Duration.ofMinutes(5),

        // How long a job waits before its next attempt: 30 seconds, then 1
        // minute, then 2, and so on, up to an hour. Backoff.fixed(duration)
        // waits the same each time.
        backoff: Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) }),

        // What happens when a job's worker is lost, so nobody knows how far it
        // got. LeaseLost.Retry runs it again; LeaseLost.Fail moves it to
        // failed_jobs.
        onLeaseLost: LeaseLost.Retry,
    },

    worker: {
        // How long a worker holds a job between renewals. It renews by itself
        // while the job runs, so this is how long a crashed worker's job waits
        // before another worker picks it up, not a limit on the job.
        lease: Duration.ofSeconds(60),

        // How long a worker waits before looking again when it found no job.
        pollInterval: Duration.ofSeconds(1),

        // How long a stopping worker waits for its running job. An orchestrator's
        // grace period must exceed this plus app.shutdown.timeoutMs.
        drainTimeout: Duration.ofSeconds(30),

        // How long a worker's main thread may stay blocked, past a job's timeout
        // or while the worker exits, before the worker kills its own process so
        // the job's lease lapses for another worker. A job whose code never
        // awaits blocks the main thread. At least 2 seconds.
        blockedThreadGrace: Duration.ofSeconds(30),
    },

    /**
     * Whether a finished job leaves a row in the finished jobs table, and for
     * how long. The framework's own job removes older rows, once an hour: any
     * worker of the connection runs it, whatever queues it was started for.
     */
    finishedJobs: {
        enabled: true,
        retention: Duration.ofDays(7),
    },
};
```

### Every setting

`default` and `connections` are required. Every other setting is optional, and one left out takes the default below.

| Setting | Default | What it accepts |
|---|---|---|
| `default` | Required. The shipped file reads `QUEUE_CONNECTION`, falling back to `'sync'` | The name of a connection under `connections` |
| `connections` | Required | An object declaring at least one connection: `{ driver: 'sync' }`, or `{ driver: 'database', connection, tables? }` |
| `connections.<name>.connection` | Required for a `database` connection | A connection name from `config/database.ts` |
| `connections.<name>.tables` | `{ jobs: 'jobs', failed: 'failed_jobs', finished: 'finished_jobs', schedules: 'job_schedules' }` | Any of the keys `jobs`, `failed`, `finished` and `schedules`, each an unquoted SQL identifier of letters, digits and underscores, starting with a letter or underscore, of at most 43 characters |
| `defaultQueue` | `'default'` | A non-empty name with no whitespace, commas, control characters or invisible formatting characters, and not `'voltis'` |
| `jobs.maxAttempts` | `3` | A whole number from 1 to 2147483646 |
| `jobs.timeout` | 5 minutes | `null` for no limit, or a `Duration` of a fixed length (no months or years), longer than zero and no longer than a timer can arm (about 24 days) |
| `jobs.backoff` | 30 seconds, doubling, up to an hour | A `Backoff`, from `Backoff.fixed()` or `Backoff.exponential()` |
| `jobs.onLeaseLost` | `LeaseLost.Retry` | `LeaseLost.Retry` or `LeaseLost.Fail` |
| `worker.lease` | 60 seconds | A `Duration` of a fixed length, longer than zero and no longer than about 24 days |
| `worker.pollInterval` | 1 second | A `Duration` of a fixed length, longer than zero and no longer than about 24 days |
| `worker.drainTimeout` | 30 seconds | A `Duration` of a fixed length, from zero to about 24 days |
| `worker.blockedThreadGrace` | 30 seconds | A `Duration` of a fixed length, from 2 seconds to about 285,000 years |
| `finishedJobs.enabled` | `true` | `true` or `false` |
| `finishedJobs.retention` | 7 days | A `Duration` of a fixed length, not negative |

What each setting does is taught where it is used: the `jobs.*` defaults on [Queueing](./queueing.md#options) and [Failures and retries](./failures-and-retries.md), the `worker.*` settings on [Workers](./workers.md), and `finishedJobs.*` on [Inspecting the queue](./inspecting-the-queue.md#finished-jobs). `jobs.*` has no `delay`: a delay is set on a call or a job class only.

### `QUEUE_CONNECTION`

A new app's `env.schema.ts` declares the variable the shipped `default` reads:

```typescript
// Illustrative — the entry in env.schema.ts
QUEUE_CONNECTION: { type: 'string', default: 'sync' },
```

So an app runs every job inside its requests until the environment says otherwise. Moving to workers is a setting, not a code change: install the tables, set `QUEUE_CONNECTION=database`, and start a worker.

### What the boot checks

The file is checked as the app boots, before anything is queued:

- **A missing required key fails the boot** with `QueueConfigMissingError`. Every app ships `config/queue.ts`, so a missing key means a missing file, and no default stands in for it: an app that lost the file should not quietly run its jobs inside its requests.
- **A value outside its domain fails the boot** with `QueueConfigInvalidError`, naming the setting by its full path:

  ```
  Queue config value '<setting path>' is invalid: <what it must be> Fix it in your app's 'config/queue.ts' and reboot.
  ```

- **The default connection's database connection must exist** in `config/database.ts`, or the boot fails with `QueueConfigInvalidError`. Only the default connection is checked at boot, since an app with no database still ships the `database` connection, unused. A job that names another connection whose database connection does not exist fails when it is queued.
- **No two tables may share a name on one database connection**, whether the names are configured or the defaults: not two tables of one queue connection, and not the tables of two queue connections. Two queue connections over one table would each prune it, and each one's workers would take the other's jobs. Tables are compared by the name of the database connection they are on, so two names in `config/database.ts` that point at one database are not seen to be the same.

---

## The `sync` driver

A connection with `driver: 'sync'` runs each job inside the call that queues it. `await this.queue(...)` resolves once the job has run.

It keeps the contract a worker keeps, so a job that works under `sync` in development works on a worker in production:

- **The payload still goes through the queue's checks.** It is refused at the push for anything a worker could not carry ([Queueing — What a payload may hold](./queueing.md#what-a-payload-may-hold)), and the job reads it back after a round trip through JSON, as it would read it from a table.
- **The job runs in a request scope of its own,** not the caller's, with its own unit of work. [Where jobs run — A `sync` job inside its caller](./where-jobs-run.md#a-sync-job-inside-its-caller) covers what that means.
- **The job runs through the same exception chain** a worker uses, its own `exceptionHandler` and the `JobKernel` mappings included ([Failures and retries](./failures-and-retries.md#the-exception-chain)).
- **`timeout` still applies.** An attempt that passes it ends with `JobTimedOutError`. Code that ignores the job's abort signal can run on in the background of the caller's process, since no worker exits to stop it.

What differs, because the caller is waiting:

- **One attempt.** `maxAttempts` is set to 1, so every failure is final. The job's `failed()` hook runs, and then the caller hears the job's own exception, as it was thrown. A `JobOutcome.retry()` from a handler is a failure here, being a retry past the last attempt. A job a handler drops with `JobOutcome.drop()` is not a failure to the caller.
- **A `delay` is not waited for.** The job runs at once, and the `Queue` channel logs a warning: `A job with a delay ran at once, because its connection uses the sync driver.`
- **Inside a transaction, the job runs at the COMMIT.** It waits for the transactions around the call to commit, and runs then, so a rollback means it never runs. A failure there has no caller to throw to: it is reported once, through the job's exception chain, and goes no further. [Queueing](./queueing.md#queueing-inside-a-transaction) has the transaction rules.
- **Jobs that queue jobs nest, to a depth of 100.** Each nested job runs inside the one that queued it. A chain deeper than that is almost always a cycle, and is refused with `SyncJobDepthExceededError`, whose message names the most recent jobs in the chain, oldest first. A worker has no such limit, since each job it runs was queued, not called.
- **No schedules.** Scheduled jobs declared on a `sync` connection never run, and the boot logs that once, on the `Queue` channel ([Scheduling](./scheduling.md#how-runs-are-queued)).
- **No worker, tables or history.** `queue:work`, `queue:install-tables`, `queue:failed`, `queue:retry` and `queue:stats` refuse a `sync` connection with `QueueDriverNotWorkableError`, naming the connections that would do.

### The `sync` driver in production

`sync` is right for development, for tests, and for an app with nothing slow to do. In production, every job on a `sync` connection holds up the request or command that queues it, so the first job each process queues on such a connection logs a warning on the `Queue` channel:

```
Queue connection '<name>' uses the sync driver, so in production every job on it runs inside the request or command that queues it, and a slow job holds that up. Point QUEUE_CONNECTION, or the connection the job names, at one with a worker. Logged for this connection's first job only.
```

An app that never queues a job never logs it. `serve`'s status box names the default connection and its driver on its `Queue` line, as `<connection> — <driver> driver`, so a server about to run its jobs inside its requests says so as it starts: `sync — sync driver`.

---

## The `database` driver

A connection with `driver: 'database'` keeps its jobs in Postgres, on the database connection its `connection` setting names from `config/database.ts`:

- **A push is an ordinary insert,** through that database connection, so a job queued inside a transaction on it goes into the transaction, and a rollback removes it. [Queueing](./queueing.md#queueing-inside-a-transaction) has the transaction rules, including when a job waits for a COMMIT instead.
- **A worker takes it** with a lease, renews the lease while the job runs, and settles it, each change one statement, so no job is ever half moved between the tables. Any number of workers can share one connection's tables ([Workers](./workers.md#how-a-worker-picks-its-next-job)).
- **What became of each job is kept** in the failed jobs table and, while `finishedJobs.enabled` is on, the finished jobs table ([Inspecting the queue](./inspecting-the-queue.md)).

### Installing the tables

`queue:install-tables` creates a connection's tables. It boots the app, to read `config/queue.ts` and `config/database.ts`:

```bash
bun voltis queue:install-tables --connection=database
```

| Option | What it does |
|---|---|
| `--connection=<name>` | The queue connection to install. Defaults to `queue.default`, which a new app reads from `QUEUE_CONNECTION`, so without it the command is refused while that names a `sync` connection |
| `--print` | Shows the SQL instead of running it, to review it or hand it to whoever manages the database |

It prints what it created and what was already there, each table named with its schema:

```
Created on queue connection '<name>': app.jobs, app.failed_jobs, app.finished_jobs, app.job_schedules
Already on queue connection '<name>': <table names>
```

- **It always creates every one of the connection's tables,** the finished jobs table included while `finishedJobs.enabled` is off, so turning it on later needs no second install.
- **It creates each table in the first schema the connection's [`searchPath`](../database/connections.md#searchpath) names,** `public` with the shipped config. Every statement the queue runs names its tables without a schema, so Postgres finds them by looking through that same list. When the first schema does not exist, or the connection's role may not use it, Postgres would pass over it and create the tables in the next schema on the list, so the command is refused with [`SearchPathSchemaMissingError`](../database/errors.md#searchpathschemamissingerror) instead, and nothing is created. A list naming nothing but `$user`, with no such schema, is refused with [`NoCreationSchemaError`](../database/errors.md#nocreationschemaerror).
- **It is safe to run again.** Every statement is `create … if not exists`, and the statements run as one, so a failure leaves nothing half made. A table already installed in a later schema on the search path is left alone, and no statement for it runs: a new, empty table in the first schema would be found ahead of it.
- **It refuses a table of the same name that is not the queue's.** A table name that reaches, on the search path, a table lacking a column the queue needs, or a view or other relation that is not a table, is refused with `QueueTableMismatchError`, naming it with its schema, what is wrong with it and the setting that renames the queue's table, and nothing is changed. `create table if not exists` would otherwise keep the other table silently, and a queue table created in another schema would hide it from every statement that names it without a schema. A table may hold more columns than the queue needs.

The framework creates these other tables itself: the session's, with `bun voltis session:install-table` ([Sessions — Commands and pruning](../session/commands-and-pruning.md#sessioninstall-table)), the mail history's, with `bun voltis mail:install-table` ([Mail — The mail history](../mail/mail-history.md)), and auth's, with `bun voltis auth:install-tables`: the users table an app gives `Auth.configure()`, where it leaves the columns the app added to its declaration for the app to add, and the tables auth keeps its reset links, magic links and verification codes in. Every other table an app uses is created by hand until migrations exist ([Declaring tables](../database/schema/declaring-tables.md)).

### The tables' SQL

What `queue:install-tables` runs for the default table names. With other names, `--print` shows the SQL for them.

<!-- queue-install-sql:start -->
```sql
create table if not exists "jobs" (
    "id" uuid primary key,
    "queue" text not null,
    "kind" text not null,
    "job" text not null,
    "payload" jsonb,
    "attempts" integer not null,
    "max_attempts" integer not null,
    "timeout_ms" integer,
    "backoff" jsonb not null,
    "on_lease_lost" text not null,
    "run_once" boolean not null,
    "available_at" timestamptz(3) not null,
    "reserved_at" timestamptz(3),
    "reserved_until" timestamptz(3),
    "reserved_by" text,
    "started_at" timestamptz(3),
    "wait_ms" bigint,
    "last_error" text,
    "created_at" timestamptz(3) not null
);
create index if not exists "jobs_queue_available_idx" on "jobs" ("queue", "available_at", "id");
create index if not exists "jobs_available_idx" on "jobs" ("available_at", "id");

create table if not exists "failed_jobs" (
    "id" uuid primary key,
    "queue" text not null,
    "kind" text not null,
    "job" text not null,
    "payload" jsonb,
    "attempts" integer not null,
    "max_attempts" integer not null,
    "timeout_ms" integer,
    "backoff" jsonb not null,
    "on_lease_lost" text not null,
    "run_once" boolean not null,
    "available_at" timestamptz(3) not null,
    "reserved_at" timestamptz(3),
    "reserved_until" timestamptz(3),
    "reserved_by" text,
    "started_at" timestamptz(3),
    "wait_ms" bigint,
    "last_error" text,
    "created_at" timestamptz(3) not null,
    "failure_kind" text not null,
    "error_class" text not null,
    "error_message" text not null,
    "error_stack" text,
    "failed_at" timestamptz(3) not null
);
create index if not exists "failed_jobs_failed_at_idx" on "failed_jobs" ("failed_at");
create index if not exists "failed_jobs_kind_failed_at_idx" on "failed_jobs" ("failure_kind", "failed_at");

create table if not exists "finished_jobs" (
    "id" uuid primary key,
    "queue" text not null,
    "kind" text not null,
    "job" text not null,
    "payload" jsonb,
    "attempts" integer not null,
    "max_attempts" integer not null,
    "timeout_ms" integer,
    "backoff" jsonb not null,
    "on_lease_lost" text not null,
    "run_once" boolean not null,
    "available_at" timestamptz(3) not null,
    "reserved_at" timestamptz(3),
    "reserved_until" timestamptz(3),
    "reserved_by" text,
    "started_at" timestamptz(3),
    "wait_ms" bigint,
    "last_error" text,
    "created_at" timestamptz(3) not null,
    "duration_ms" bigint not null,
    "finished_at" timestamptz(3) not null
);
create index if not exists "finished_jobs_finished_at_idx" on "finished_jobs" ("finished_at");

create table if not exists "job_schedules" (
    "task" text primary key,
    "job" text not null,
    "last_run_due_at" timestamptz(3) not null
);
```
<!-- queue-install-sql:end -->

The `jobs` table holds jobs that are waiting or running; the others hold their history and the schedule's record. Which columns an app may read, for a dashboard or an alert, is on [Inspecting the queue](./inspecting-the-queue.md#the-columns-a-dashboard-reads).

### Renaming the tables

Give the queue other names when your app already has a table called `jobs`, or when two queue connections share one database connection:

```typescript
// Illustrative — a connection under queue.connections
database: {
    driver: 'database',
    connection: 'primary',
    tables: { jobs: 'queue_jobs', failed: 'queue_failed_jobs', finished: 'queue_finished_jobs', schedules: 'queue_job_schedules' },
},
```

A name left out keeps its default. Each index is named after its table, which is why a table name is held to 43 characters: Postgres truncates an identifier longer than 63 bytes without saying so, which could give two indexes one name. Rename the tables before you install them; the framework moves no rows between names.

### What checks the tables

Every worker, as it starts, and every command that reads the tables (`queue:failed`, `queue:retry` and `queue:stats`) checks the connection's tables first, so a problem is named rather than met as the database server's own error:

- **A missing table** is `QueueTablesMissingError`:

  ```
  Queue connection '<name>' is missing one or more of its tables: <table names>. Create them with 'queue:install-tables --connection=<name>', adding '--print' to see the SQL.
  ```

  A push to a connection whose tables are missing fails the same way.
- **A table under one of the queue's names that is not the queue's** is `QueueTableMismatchError`, as for the install.
- **The finished jobs table is not checked** while `finishedJobs.enabled` is off, since nothing writes to it then.

A worker that finds a table missing or mismatched exits at once rather than waiting, since only a deploy can fix it ([Workers — Database outages](./workers.md#database-outages)).

---

## Several connections

An app can declare as many connections as it needs, each with its own driver, and each `database` connection with its own tables. A second database connection keeps a kind of work apart, on a database of its own:

```typescript
// Illustrative — config/queue.ts, the connections block
connections: {
    sync: { driver: 'sync' },

    database: {
        driver: 'database',
        connection: 'primary',
    },

    // Reports wait on the reporting database, a connection from config/database.ts.
    reports: {
        driver: 'database',
        connection: 'reporting',
    },
},
```

A job class names its connection with a static, and a call can name another, which wins:

```typescript
// modules/Reports/Application/Jobs/BuildMonthlyReportJob.ts
import { Job } from '@shared/Application/Jobs/Job';
import type { ReportBuilderInterface } from '@modules/Reports/Application/Contracts/ReportBuilderInterface';

export class BuildMonthlyReportJob extends Job<{ reportId: string }>
{
    public static override readonly connection = 'reports';

    public constructor(private readonly reports: ReportBuilderInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.reports.build(this.payload.reportId, this.context.signal);
    }
}
```

- **A worker serves one connection,** the default one unless `--connection` names another, so each `database` connection needs workers of its own: `bun voltis queue:work --connection=reports`.
- **Each `database` connection needs its tables installed:** `bun voltis queue:install-tables --connection=reports`.
- **A connection name nothing declares** is refused at the push with `UnknownQueueConnectionError`, which lists the configured names.
- **Queues are separate from connections.** A queue is a named line of jobs on one connection: a worker can take from some of a connection's queues and leave others, and a busy queue is often better served by a worker of its own than by a connection of its own ([Workers](./workers.md#how-a-worker-picks-its-next-job)).

---

## Drivers not yet implemented

`sync` and `database` are the drivers there are.

- **Redis and SQS drivers** — *Not yet implemented.* They are planned, with no date. Use the `database` driver.
- **Custom drivers** — *Not yet implemented.* An app cannot register a driver of its own.

---

## Related

- [Workers](./workers.md) — `queue:work`, which runs a `database` connection's jobs, and the `worker.*` settings.
- [Queueing](./queueing.md) — the options a call takes, what a payload may hold, and how a job stands or falls with a transaction.
- [Where jobs run](./where-jobs-run.md) — the scope a job runs in, a `sync` job inside its caller included.
- [Inspecting the queue](./inspecting-the-queue.md) — the tables as a history, and the commands that read them.
- [Running in production](./production.md) — installing the tables in a deploy, and the capacity each worker needs.
- [Database configuration](../database/configuration.md) — the database connections a `database` queue connection names.
- [Mail — Queueing mail](../mail/queueing-mail.md) — a queued mail, which a `database` connection's workers send.

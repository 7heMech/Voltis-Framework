# Inspecting the queue

A database connection keeps its jobs in tables, and those tables are also the queue's history: what is waiting, what is running and for how long, what failed and why, what finished and how long it waited first. The commands `queue:stats`, `queue:failed` and `queue:retry` read them for you, and an app can query the tables itself for a dashboard.

Everything here belongs to the `database` driver. A `sync` connection runs each job inside the call that queues it, and keeps no history ([Connections and drivers — The `sync` driver](./connections-and-drivers.md#the-sync-driver)).

---

## At a glance

- **`queue:stats`** shows what a connection holds now: each queue's waiting jobs and the oldest one's wait, the jobs running and for how long, the jobs whose workers were lost, the failed jobs, and the schedule.
- **`queue:failed`** lists failed jobs, newest first; `--unknown` lists only those whose outcome is unknown.
- **`queue:retry`** puts failed jobs back on their queues: by id, every failed job of one class with `--job`, or `--all`. A `runOnce` job goes back only with `--force`.
- **The oldest wait is the figure that says more workers are needed.** `queue:stats` shows it per queue, and the finished jobs table records each job's `wait_ms`.
- **Finished jobs are kept for 7 days by default,** and a framework job prunes older ones every hour.
- **Failed jobs are kept until the app removes them:** nothing prunes the failed jobs table.

---

## The tables as a history

`queue:install-tables` creates the tables for each database connection, named in `config/queue.ts` ([Connections and drivers — The tables' SQL](./connections-and-drivers.md#the-tables-sql) shows them in full). With the default names:

| Table | Holds |
|---|---|
| `jobs` | Every job that is waiting or running |
| `failed_jobs` | Every job that failed and will not run again unless someone retries it |
| `finished_jobs` | Every job that finished, while `finishedJobs.enabled` is on, for `finishedJobs.retention` |
| `job_schedules` | One row for each schedule entry, recording the last run a worker queued |

A job keeps its id as it moves from one table to the next, and its row keeps every column it had: `failed_jobs` and `finished_jobs` hold the columns of `jobs`, plus their own.

**Read them freely; change them only through the commands.** A worker that takes a row holding values it cannot trust, such as one edited by hand, moves it straight to the failed jobs table with `InvalidJobRowError`, without running it. Deleting old rows from the failed jobs table is the one change the app makes itself ([Failed jobs are kept](#failed-jobs-are-kept)).

### The columns a dashboard reads

Every table that holds jobs has these:

| Column | Holds |
|---|---|
| `id` | The job's id, time-ordered, and the same through every attempt and every `queue:retry` |
| `queue` | The queue it is on |
| `kind` | `job`, `listener` for a delivery to a queued listener, or `framework` for one of the framework's own jobs |
| `job` | The class it runs, as a key: where the class is declared, then `#`, then its name |
| `attempts` | The attempts it has used, each counted when a worker took it |
| `max_attempts` | How many attempts it has in all |
| `available_at` | When a worker may next take it: when it was queued, after its delay, or after its retry's backoff |
| `created_at` | When it was first queued |
| `wait_ms` | How long it waited between becoming available and a worker first taking it, in milliseconds |
| `last_error` | The message of the error its last failed attempt ended with |

`wait_ms` is the one to watch. It is set once, when a worker first takes the job, and counted from `available_at`, so a job queued with a delay is not counted as waiting during its delay. A retry does not change it. A queue whose jobs wait longer and longer needs more workers ([Running in production — Capacity](./production.md#capacity)).

The jobs table also holds who has each running job: `reserved_by` names the worker (`host:pid:` and a random part, the id its log lines carry), `reserved_at` is when it took the job, and `reserved_until` when its lease lapses unless it is renewed. `started_at` is set only for a `runOnce` job, once its one start has been claimed.

The failed jobs table adds `failure_kind` (`failed`, or `outcome-unknown` when the job's worker was lost after it may have started), `error_class`, `error_message`, `error_stack` and `failed_at`. An error's text over 1 MiB in UTF-8 is cut short, ending ` … (truncated)`. The exported `JobFailureKind` from `voltis/queue` names the kinds of failure.

The finished jobs table adds `duration_ms`, how long the attempt that finished ran, and `finished_at`.

The schedules table holds `task`, a key for the entry, `job`, the key of its job class, and `last_run_due_at`, the time the last run a worker queued was due, never the time it was queued ([Scheduling — How runs are queued](./scheduling.md#how-runs-are-queued)).

### Querying them

How long jobs waited, and ran, over the last hour, by queue:

```sql
select queue,
       count(*) as jobs,
       percentile_cont(0.95) within group (order by wait_ms) as wait_ms_p95,
       max(wait_ms) as wait_ms_max,
       avg(duration_ms) as duration_ms_average
from finished_jobs
where finished_at > now() - interval '1 hour'
group by queue
order by queue;
```

What failed over the last day, by class:

```sql
select job, failure_kind, count(*) as failures
from failed_jobs
where failed_at > now() - interval '1 day'
group by job, failure_kind
order by failures desc;
```

Read from the database connection the queue connection names (its `connection` in `config/queue.ts`), on its write side: that is where the queue writes, and a replica can lag behind it.

---

## `queue:failed`

Lists a connection's failed jobs, newest first:

```bash
bun voltis queue:failed
bun voltis queue:failed --unknown --limit=20
```

| Option | Does |
|---|---|
| `--connection=<name>` | The queue connection to read (default: the default connection) |
| `--unknown` | Lists only jobs whose outcome is unknown: their worker was lost after they may have started |
| `--limit=<n>` | The most jobs to list (default: 50) |

Each row shows the job's `ID`, its `Job`, named by its module and class as [`queue:retry --job`](#retrying-one-classs-jobs---job) takes it, its `Queue`, its `Attempts` (with `(runs once)` beside a `runOnce` job), its `Outcome` (`failed` or `unknown`), when it `Failed at`, and the start of its `Error`, its class and message, cut at 120 characters. When the list reaches its limit, it says `Showing the newest <limit>. Pass --limit to see more.` When any row's outcome is unknown, it ends:

```
An unknown outcome means the job's worker was lost after the job may have started, so it may have done its work. Check before retrying one with queue:retry.
```

The full error, its stack and the payload are in the row, for a query to read.

**A failed job's attempts are the ones its workers took it for.** A worker that reclaims a job from a lost worker only to fail it without running it adds no attempt, so a job whose worker was lost on its last attempt shows 3 attempts out of 3, and a `runOnce` job's attempts count the workers lost while they held it ([Failures and retries — It can run more than once](./failures-and-retries.md#it-can-run-more-than-once)).

---

## `queue:retry`

Puts failed jobs back on their queues, to run again:

```bash
bun voltis queue:retry 019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b
bun voltis queue:retry --job=Orders:SendOrderReceiptJob
bun voltis queue:retry --all
```

| Option | Does |
|---|---|
| `<ids…>` | The ids of the failed jobs to retry, as `queue:failed` shows them |
| `--job=<Module>:<ClassName>` | Retries every failed job of one class, named by its module and its class name |
| `--all` | Retries every failed job on the connection |
| `--force` | Retries `runOnce` jobs too, though each may already have done its work |
| `--connection=<name>` | The queue connection to retry on (default: the default connection) |

Give the ids, `--job` or `--all`: exactly one of the three.

A retried job goes back as new: no attempts used, no wait recorded, no start claimed and no last error, available at once. It keeps its id, so `this.context.jobId` is the same as before, and the time it was first queued, so `this.context.queuedAt` is too. Its options are the ones stored on its row when it was first queued, its `max_attempts`, timeout, backoff and `onLeaseLost`, not the job class's or `config/queue.ts`'s as they are now.

**A `runOnce` job stays where it is** unless `--force` is given, whether it is named by id or falls under `--job` or `--all`, since putting it back could do its work twice:

```
Left <count> runOnce job(s) where they are: each may already have done its work, so retrying it could do that work twice. Pass --force to retry them anyway; each still runs at most once from there.
```

An id that names no failed job, or is not an id at all, is reported as `No failed job has the id(s): <ids>.`, and the rest are retried. A delivery to a queued listener is retried like any job, and runs its listener again.

**A queued mail with one attempt, the default, is a `runOnce` job,** `voltis:DeliverQueuedMailOnceJob`, so it goes back only with `--force`: the queue cannot tell whether it was sent, since its worker may have been lost after the mail server took it, and retrying it could send it twice. A mail queued with more than one attempt is `voltis:DeliverQueuedMailJob`, and goes back without `--force` ([Mail — Queueing mail](../mail/queueing-mail.md)).

### Retrying one class's jobs: `--job`

`--job` takes the module that declares the job class, a colon, and the class's name. It retries every failed job of that class on the connection, whichever queue each was on:

```bash
bun voltis queue:retry --job=Orders:SendOrderReceiptJob
```

```
Put 12 failed job(s) of 'Orders:SendOrderReceiptJob' back on their queues on 'database'.
```

The module is part of the name because two modules can each declare a class of the same name. A class is named by where it is declared:

| The class is declared | Its name |
|---|---|
| Under `modules/<Module>/` | `<Module>:<ClassName>`, as in `Orders:SendOrderReceiptJob` |
| Under `shared/` | `Shared:<ClassName>`, as in `Shared:SendStatusReportJob` |
| By the framework | `voltis:<ClassName>`, as in `voltis:PruneFinishedJobsJob` |

- **`queue:failed` and `queue:stats` show each job by this name,** in their `Job` columns, so a name can be copied from either into `--job`. A job whose class has no such name is shown by its class name alone.
- **The name is matched whole and exactly,** capitals included.
- **A delivery to a queued listener is named by its listener class,** as in `Accounts:SendWelcomeEmail`.
- **The class's `runOnce` jobs stay** unless `--force` is given too, as under `--all`, and the command still exits `0`.
- **Two classes of one name in one module,** in different files, share a name, so the failed jobs of both are retried.
- **A job is named by where its class was when the job was queued.** After a class moves to another module, its older failed jobs keep the old module's name, and fail again when retried, since no class is left at the old place ([Jobs — Moving or renaming a job class](./jobs.md#moving-or-renaming-a-job-class)).
- **A class declared outside `modules/` and `shared/` has no such name.** Retry its jobs by id.

**A name that no failed job has retries nothing,** and the command exits `1`. It suggests the names close to the one given, in case it was mistyped, and lists every name that does have failed jobs, with how many:

```
No failed job on queue connection 'database' has the class 'Orders:SendOrderReciptJob'. Did you mean Orders:SendOrderReceiptJob?
The failed jobs on 'database' are of: Billing:ChargeCardJob (1 job), Orders:SendOrderReceiptJob (12 jobs).
```

The name is looked for among the connection's failed jobs, not among the classes in the app's code. So a class that exists and has no failed jobs gets the same answer as a class that does not exist, and a connection with no failed jobs at all answers `…: the connection has no failed jobs.`

**A value in any other form is refused** before anything is read, with exit code `2`. A class name given alone is told what is missing:

```
--job takes a job's module and its class name, as in --job=Orders:SendOrderReceiptJob. 'SendOrderReceiptJob' names no module.
```

---

## `queue:stats`

Shows what a connection holds right now:

```bash
bun voltis queue:stats
bun voltis queue:stats --connection=database
```

It reads in sections:

- **Each queue:** how many jobs are `Ready`, `Delayed` (waiting for a delay or a retry's backoff), `Running`, and `Lapsed` (held by a worker whose lease has lapsed), and how long the oldest ready job has waited. When the connection holds no jobs, it says `Queue connection '<connection>' holds no jobs.`
- **Running now:** each running job, its attempts, the worker holding it, and how long it has run.
- **Held by a lapsed lease:** each job whose worker was lost while running it, and how long it has been held. The next worker looking for a job reclaims it, and runs or fails it as its options say ([Failures and retries](./failures-and-retries.md#when-a-worker-is-lost)).
- **Failed jobs:** how many, and how many of those have an unknown outcome.
- **Finished jobs:** how long they are kept, and how long ago the oldest finished. When the oldest is well past the retention, it says pruning is not keeping up ([Finished jobs](#finished-jobs)).
- **Scheduled jobs:** each schedule entry on this connection, its expression and time zone, when the last run a worker queued was due, and when the next is due.

The lists of running and lapsed jobs show at most 100 rows each, the job held longest first.

**The oldest wait says when more workers are needed.** A queue's oldest ready job waiting for minutes, while its workers are busy, means the queue needs more workers. A job waiting while no worker is running means a worker should be started. `queue:stats` tells these cases apart for you, and ends with a warning for each kind of work no worker is serving:

| The warning begins | When |
|---|---|
| `No worker is taking jobs on queue connection '<connection>'.` | Ready jobs have waited longer than `worker.pollInterval` plus a minute, and no job on the connection is running |
| `No worker is running the schedule on queue connection '<connection>'.` | A scheduled run came due more than 10 minutes ago, and no worker queued it |
| `Scheduled jobs are declared on a queue connection no worker can serve.` | A schedule entry is on a connection whose driver is not `database`, such as a `sync` one, so it never runs |

Each warning goes on to name the work it is about and what to do. Under `--quiet`, the warnings' first lines are all that shows.

`queue:stats` exits 0 when it could read the connection, whatever it warns of, so a script that should fail on a warning reads the output, not the exit code.

---

## Running the commands

These commands run in a booted app, from inside its project directory, and read the connection's tables from the write side of its database connection:

- **The connection must use the `database` driver.** Without `--connection`, each command reads the default connection, so in an app whose default is `sync`, name the database one: `--connection=database`. A `sync` connection is refused with `QueueDriverNotWorkableError`, which names the connections that would do.
- **The tables are checked first,** as a worker checks them, so a missing or mismatched table is named, with what to run or change, rather than met as the database's own error ([Connections and drivers — What checks the tables](./connections-and-drivers.md#what-checks-the-tables)).
- **Every value read from a row is sanitised** before it reaches the terminal.

| Command | Exits |
|---|---|
| `queue:failed` | `0` when it listed the jobs, or found none; `2` when `--limit` is not a whole number of at least 1; `1` when it cannot read the connection |
| `queue:retry` | `0` when every job named by id was retried, when `--all` was given, or when `--job` named a class that has failed jobs; `1` when a job named by id was not retried, because no failed job has its id or it is a `runOnce` job left without `--force`, or when no failed job has the class `--job` names; `2` when given more than one of ids, `--job` and `--all`, or none of them, or a `--job` value in the wrong form; `1` when it cannot read the connection |
| `queue:stats` | `0` when it read the connection, whatever it warns of; `1` when it cannot |

---

## How queued work shows

**A delivery to a queued listener** is a row like any job's, with `kind` set to `listener`. The commands name it by its listener's class, it waits on its listener's queue, and it fails, is listed and is retried as a job is.

**A framework job,** such as the prune of finished jobs or of expired sessions ([Sessions — The scheduled prune](../session/commands-and-pruning.md#the-scheduled-prune)), runs on the `voltis` queue, with `kind` set to `framework`. The commands mark it as the framework's, as `voltis:PruneFinishedJobsJob (framework)`, beside the app's own jobs in every table and list. A queued mail is a framework job too, `voltis:DeliverQueuedMailOnceJob` for a mail with one attempt or `voltis:DeliverQueuedMailJob` for one with more, but it runs on the app's own queue, the one the mail was queued on, never on `voltis`. So is the hourly prune of the mail history, `voltis:PruneMailHistoryJob`, which runs on `voltis` ([Mail — The mail history](../mail/mail-history.md)). A queued auth email, such as a password reset, is `voltis:SendAuthMailJob`, on the app's own queue, and the hourly prune of expired auth links and codes is `voltis:PruneAuthTokensJob`, on `voltis`.

---

## Finished jobs

A job that finishes leaves a row in the finished jobs table, kept for a while so its wait and duration can be read. These settings in `config/queue.ts` control it:

```typescript
// Illustrative — part of config/queue.ts
finishedJobs: {
    enabled: true,
    retention: Duration.ofDays(7),
},
```

| Setting | Default | Does |
|---|---|---|
| `finishedJobs.enabled` | `true` | Whether a finished job leaves a row. Off, a finished job is removed, and the finished jobs table is neither needed nor pruned |
| `finishedJobs.retention` | 7 days | How long a row is kept before the prune removes it |

**The prune is a framework job.** On each database connection, while finished jobs are kept, the framework schedules `PruneFinishedJobsJob` every hour, on the hour in UTC. Any worker of the connection runs it, whatever queues the worker was started for, since every worker also serves the framework's `voltis` queue, and one claim per run means it runs once each hour however many workers there are. It removes rows older than the retention in batches, gets one attempt and a 10-minute timeout, and whatever one run leaves, the next removes. While no worker runs for the connection, nothing prunes it.

**Pruning that falls behind is reported.** When the oldest finished job is more than two hours past the retention, the prune job and every worker starting for the connection log this warning on the `Queue` channel:

```
The oldest finished job is well past `finishedJobs.retention`, so pruning the finished jobs table has not been keeping up: the framework's prune job has been failing, or no worker has been running for this queue connection. Look for PruneFinishedJobsJob in `queue:failed`, and at its last run in `queue:stats`.
```

`queue:stats` says the same beneath its finished jobs line.

---

## Failed jobs are kept

Nothing prunes the failed jobs table, and no command deletes from it: a command to delete failed jobs is *Not yet implemented*. A failed job stays until `queue:retry` puts it back or the app removes it.

To remove old failures, run the SQL yourself, against the database the queue connection names, with the failed jobs table's name from `config/queue.ts`:

```sql
-- Failed jobs older than 30 days.
delete from failed_jobs
where failed_at < now() - interval '30 days';
```

To keep the jobs whose outcome is unknown until someone has checked them, delete only the plain failures:

```sql
delete from failed_jobs
where failure_kind = 'failed'
  and failed_at < now() - interval '30 days';
```

A job of the app's own, declared in a module's `schedule()` hook, can run the statement on a timetable ([Scheduling](./scheduling.md#declaring-a-schedule)).

---

## Related

- [Failures and retries](./failures-and-retries.md) — how a job reaches the failed jobs table, and what an unknown outcome means.
- [Workers](./workers.md) — how a worker takes jobs, which is what the waits measure.
- [Scheduling](./scheduling.md) — the schedule `queue:stats` shows, and its record in the schedules table.
- [Connections and drivers](./connections-and-drivers.md) — the tables' SQL, their names, and `queue:install-tables`.
- [Running in production](./production.md) — reading the waits to size the workers.
- [Console output](../console/output.md) — `--quiet` and the other output flags every command takes.
- [Mail — Queueing mail](../mail/queueing-mail.md) — the queued mail jobs these commands list, and sending a failed mail again.

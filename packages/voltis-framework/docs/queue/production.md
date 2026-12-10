# Running in production

Workers in production need something that keeps them running, a grace period long enough for their drain, enough database connections for every process, and a deploy that checks the new code can run before it stops the old. This page covers each.

Before any of it, the app needs a `database` connection to queue on. A new app queues on `sync`, which runs every job inside the request or command that queues it: set `QUEUE_CONNECTION=database` in production, and install the tables ([Connections and drivers — Installing the tables](./connections-and-drivers.md#installing-the-tables)).

---

## Choosing how workers run

Workers run in one of these ways, never both:

- **Under a process manager:** one `queue:work` per container or unit, which the manager starts, restarts and stops. This is the way for containers and orchestrators, and for any host whose services already run under systemd. More throughput is more containers or units.
- **With `queue:start`:** a supervisor of Voltis's own keeps N workers running on one host, for a host where nothing else does that ([The supervisor](./supervisor.md)).

Never run `queue:start` under a process manager. It returns once its workers are running, so the manager sees the process it started exit, and may start it again, or stop the processes it left behind.

### Run the entry, not `bun voltis`

Give a process manager the app's entry directly:

```bash
bun main.ts queue:work
```

or, from a build:

```bash
bun dist/main.compiled.js queue:work
```

`bun voltis queue:work` runs the worker as a child of `bun`'s script runner. A SIGTERM sent to the runner reaches the worker, which drains, but a SIGKILL sent to the runner's pid alone leaves the worker running. Running the entry directly makes the worker the process the manager watches, as the supervisor does for its own workers. A manager that stops a service's whole process group, as Docker and systemd do, stops both either way.

### Restart on every exit

A worker exits with code `0` when it recycles: after `--max-jobs` or `--max-seconds`, when a job's code outlived its attempt, or when its lease thread died ([Workers — How a worker ends](./workers.md#how-a-worker-ends)). It exits with code `1` when a [fatal failure](../system/uncaught-failures.md) stopped it. So the manager must restart it on every exit, never only on a failure:

- Docker: `restart: always` (or `unless-stopped`), never `on-failure`.
- systemd: `Restart=always`.

A Compose service for workers:

```yaml
# Illustrative — compose.yaml
services:
  worker:
    image: my-app:latest
    working_dir: /app
    command: ["bun", "dist/main.compiled.js", "queue:work"]
    environment:
      QUEUE_CONNECTION: database
    restart: always
    stop_grace_period: 90s
```

Run more of it with `docker compose up -d --scale worker=4`.

A systemd unit, one instance per worker:

```ini
# Illustrative — /etc/systemd/system/app-worker@.service
[Unit]
Description=App queue worker %i
After=network-online.target

[Service]
WorkingDirectory=/srv/app
ExecStart=/usr/local/bin/bun dist/main.compiled.js queue:work
Environment=QUEUE_CONNECTION=database
Restart=always
TimeoutStopSec=90

[Install]
WantedBy=multi-user.target
```

Start three with `systemctl enable --now app-worker@1 app-worker@2 app-worker@3`.

---

## Grace periods

A process manager stops a worker with SIGTERM, waits its grace period, then sends SIGKILL. The worker uses that time to drain: it lets its running job finish, then shuts the app down ([Workers — Stopping a worker: the drain](./workers.md#stopping-a-worker-the-drain)). The grace period must be longer than all of these together:

- **`worker.drainTimeout`** (30 seconds by default), for the running job to finish;
- **up to 10 seconds more** for a job whose code ignores its abort signal once the drain stops it, which the worker waits for before it shuts down;
- **`app.shutdown.timeoutMs`** (30 seconds by default), for the app's shutdown that follows ([Graceful shutdown](../system/shutdown.md));
- **the longest `failed()` hook,** which a drain never cuts short: a job that fails for the last time during the drain runs its hook for up to the job's timeout, or 60 seconds for a job with no timeout ([Workers — A `failed()` hook can hold a drain](./workers.md#a-failed-hook-can-hold-a-drain)).

With the defaults, that is more than 70 seconds, before any hook; the examples above give 90. Check your manager's own default, which is often shorter: Docker waits 10 seconds unless `stop_grace_period` says otherwise, Kubernetes 30 seconds unless `terminationGracePeriodSeconds` says otherwise, and systemd 90 seconds unless `TimeoutStopSec` says otherwise.

A worker killed during its drain loses nothing that was stored, but the job it was running keeps its lease until the lease lapses, up to `worker.lease` later. Another worker then takes it and runs it again, using an attempt, or fails it without running it when it may not run again ([Failures and retries](./failures-and-retries.md#when-a-worker-is-lost)).

---

## Capacity

Each process opens database connections of its own. Add them up for each database server:

- **Every process that uses a database entry** (the HTTP server, each worker, and each command while it runs) opens a pool for each side of each entry it uses: one for an unsplit entry, a write and a read pool for a split one. Each pool holds up to that side's `pool.max`, 10 by default ([Pooling](../database/pooling.md#the-settings)).
- **Each worker adds one connection** for its lease thread, outside its pools, on the write side of the database connection its queue connection names.
- **The supervisor opens none.** It boots nothing.
- **A deploy adds its checks.** `queue:work --check`, and the check `queue:restart` runs while the old workers are still running, each boot the app, and hold their pools and a lease thread connection for as long as they run.

Compare the total with the server's `max_connections`, less the connections it keeps for superusers.

For example: one server process and four workers, on one unsplit `primary` entry with the default `pool.max` of 10, need up to (1 + 4) × 10 + 4 = 54 connections, before any command or deploy check. With eight workers it is (1 + 8) × 10 + 8 = 98, which a server allowing 100 cannot hold beside anything else.

A worker runs one job at a time, so it rarely needs a pool as large as a server's. Each process reads its own config, so a worker can be given a smaller `pool.max` through a variable your `config/database.ts` reads with `env()`, set only in the workers' environment.

### Checking the database server

Before adding workers, check what the server allows and what it already holds, in `psql`:

```sql
SHOW max_connections;
SHOW superuser_reserved_connections;
SHOW reserved_connections;
SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend';
```

`max_connections` is the server's limit. The two reserved settings are kept back for superusers and for roles granted `pg_use_reserved_connections` (`reserved_connections` exists from PostgreSQL 16), so an ordinary role can open the limit less both. The last line counts the client connections open now, other apps and tools included. A managed database often sets the limit by instance size, so read it on the server rather than assume the default of 100. Changing `max_connections` takes effect only when the server restarts.

### Going over the limit

A pool opens connections only as it needs them, up to `pool.max` ([Pooling](../database/pooling.md#the-settings)), so a deployment can stay under the limit while it is quiet and go over it under load, or once more workers start. Past the limit, Postgres refuses each new connection, with "sorry, too many clients already", or "remaining connection slots are reserved" when only the reserved ones are left, and Voltis raises [`ConnectionFailedError`](../database/errors.md#connectionfailederror) carrying that message. Connections already open keep working.

- **A request that needs a new connection fails** with that error.
- **A worker treats it as a database outage:** it takes no jobs, logs a warning on the `Queue` channel with Postgres's message as its `reason`, and tries again, waiting longer after each failure in a row, up to 30 seconds ([Workers — Database outages](./workers.md#database-outages)).
- **A starting worker whose lease thread cannot open its connection does not start.** It fails with [`LeaseThreadStartError`](./errors.md#leasethreadstarterror), and under `queue:start` its supervisor restarts it ([The supervisor — Restarts](./supervisor.md#restarts)).

Voltis does not add up connections across processes, so nothing warns before the limit is reached, and the message you see is Postgres's own. When it appears, add up the processes as above, then lower the workers' `pool.max` or raise the server's limit.

---

## Database outages and health checks

A worker that cannot reach its database does not exit: it logs a warning on the `Queue` channel and waits for the database, as does a worker starting during an outage ([Workers — Database outages](./workers.md#database-outages)).

So:

- **A liveness check that asks whether the process is alive is right as it is.** Restarting a worker during an outage would not help: a fresh worker would wait too, after a boot of its own.
- **To know jobs are being taken,** watch the `Queue` channel's warnings, and `queue:stats`, which shows the oldest wait on each queue, and warns when ready jobs are waiting while nothing on the connection is running ([Inspecting the queue](./inspecting-the-queue.md#queuestats)).
- **To check that a worker could start now,** run `queue:work --check`: it fails at once when the database cannot be reached, where a worker would wait ([Workers — Checking a worker can start](./workers.md#checking-a-worker-can-start)).

---

## Deploys

### Install the tables first

Run `queue:install-tables` once for each `database` connection in each environment, before the first worker starts there. It is safe to run on every deploy, since it creates only what is missing and refuses to touch a table that is not the queue's. `--print` shows the SQL, for a database whose schema someone else manages ([Connections and drivers — Installing the tables](./connections-and-drivers.md#installing-the-tables)).

### Restart the workers on every deploy

A worker loads the app's code, its config and its schedule once, when it boots, and runs that release until it stops. So a running worker never picks up a deploy: every deploy that changes any of them restarts the workers. Until it does, a worker started again after a crash or a recycle boots whatever release is on disk, so old and new workers run side by side ([Old workers and new jobs](#old-workers-and-new-jobs)).

1. **Check the new release can run a worker,** from its own entry: `bun main.ts queue:work --check`, or the bundle's. It takes no job, and exits `1` naming what would stop a worker ([Workers — Checking a worker can start](./workers.md#checking-a-worker-can-start)).
2. **Restart the workers.** Under the supervisor, `queue:restart`, which runs that check itself while workers are running and stops nothing when it fails ([The supervisor](./supervisor.md#queuerestart)). `queue:stop` followed by `queue:start` also restarts them, but without the check, so a release that cannot run a worker is found only after the old workers have stopped. Under a process manager, its own rolling restart, which stops each worker with SIGTERM, so each drains.

A worker stopped this way lets its running job finish. Jobs queued while no worker runs wait for the new ones.

### Old workers and new jobs

During a rolling deploy, old and new workers run side by side:

- **An old worker can take a job only the new code knows,** such as one of a job class the new release added: an ordinary failed attempt, so a new worker picks the job up while it has attempts left ([Failures and retries — `JobClassNotFoundError` during a deploy](./failures-and-retries.md#jobclassnotfounderror-during-a-deploy)).
- **A new worker runs jobs the old code queued,** with the payload the old code gave them. A job class whose payload changes in a release should read both shapes until the old jobs have run.
- **Moving or renaming a job class** leaves the jobs waiting under its old name with no class to run: [Jobs](./jobs.md#moving-or-renaming-a-job-class) says how to deploy such a change.

---

## Workers from the compiled bundle

A worker runs from the bundle as from `main.ts`: `bun dist/main.compiled.js queue:work` under a process manager, or `queue:start --dist` under the supervisor. Its lease thread starts from the same bundle, which hands it over through `runFromCommandLine()`, as a new app's `main.ts` does. So each worker loads the app's code twice, once for its main thread and once for its lease thread, and the supervisor loads it too, though neither the lease thread nor the supervisor boots the app. Smaller entries for the lease thread and the supervisor, which would cut each worker's memory, are planned (*Not yet implemented*).

In a build, job classes, queued listeners and scheduled jobs are found by identity, through the compiled class registry, never by their names, which a minifier changes. So a job class must be exported from its file, and a change that adds or moves job classes should be exercised under `bun voltis build --minify` before it ships ([Production builds](../deployment/production-builds.md#the-compiled-class-registry)). The bundle reads `config/*.ts` and `env.schema.ts` at runtime, so they ship beside it ([Config and env in production](../deployment/config-and-env-in-production.md)).

---

## The `sync` driver in production

A `sync` connection in production runs each job inside the request or command that queues it, and logs a warning at the first job on it in each process. [Connections and drivers](./connections-and-drivers.md#the-sync-driver-in-production) has the warning and what it means.

---

## Logs from several processes

A server and its workers can write to one log file, each rotating it in turn, without losing or tearing a line. Lines a job logs carry the job's id as their request id, and the worker's own lines carry its worker id, so one job's lines, or one worker's, can be found in the shared file ([Workers — Logs](./workers.md#logs)). [Transports — Sharing a log file across processes](../logging/transports.md#sharing-a-log-file-across-processes) has the details.

---

## Related

- [Workers](./workers.md) — the drain, recycling, timeouts and database outages a deployment plans around.
- [The supervisor](./supervisor.md) — `queue:start` and `queue:restart`, for a host with no process manager.
- [Connections and drivers](./connections-and-drivers.md) — `QUEUE_CONNECTION`, the tables a deploy installs, and the `sync` driver's production warning.
- [Graceful shutdown](../system/shutdown.md) — the shutdown each worker runs after its drain, and `app.shutdown.timeoutMs`.
- [Pooling](../database/pooling.md) — the pools each process opens, and `pool.max`.
- [Config and env in production](../deployment/config-and-env-in-production.md) — what ships beside a build, and the deployment checklist.
- [Uncaught failures](../system/uncaught-failures.md) — what ends a worker or the server with exit `1`, and where the stderr line goes.

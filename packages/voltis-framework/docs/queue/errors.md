# Errors

Every error the job runtime and the queue define extends a family base, a module-level class that extends `Error` directly:

- **`JobError`**, from `voltis/job`: something the job runtime could not do, such as run a class that is not a job, carry a payload a queue cannot store, or finish an attempt within its timeout.
- **`QueueError`**, from `voltis/queue`: something the queue could not do, such as read its config, take a job at this point, use its tables or start a worker's lease thread.

Each is a mechanism failure, not a business rule, so neither extends `DomainException` or `AppException`. Every class has a stable `code`, a `displayName`, and takes an optional `{ cause }`. Branch on `code` or `instanceof`, never on message text, which is written for people.

No message carries a value from a payload or an event. A payload refusal names where the value sits, such as `payload.user.tags[2]`, and writes a key that is not a plain name as `[<key>]`. Messages name classes, class keys, connections, tables, columns and file paths.

Where an error is met decides who hears it:

- **At boot,** a refusal fails the boot, before the server accepts a request or a worker takes a job.
- **At a push,** a refusal is thrown to the code that queued the job, the same under every driver: the `HttpKernel`'s mappings see it in a request, the `ConsoleKernel`'s in a command that runs in a request scope, and the `JobKernel`'s inside a job.
- **During an attempt,** a failure goes through the job's exception chain, which [Failures and retries](./failures-and-retries.md) teaches. [Catching both families](#catching-both-families) says which of these errors a `JobKernel` mapping sees.
- **In a worker or a queue command,** a failure ends the command with its message on standard error and exit code `1`, and an option the command refuses ends it with exit code `2`. `queue:work`, `queue:failed`, `queue:retry` and `queue:stats` run outside any request scope, and the supervisor's commands run without booting the app, so their failures meet only the console's default handler; `queue:install-tables` runs in a request scope, so the app's `ConsoleKernel` mappings see its failures first ([Console — Exception handling](../console/exception-handling.md#the-chain)).

Some classes are not exported from `voltis/job` or `voltis/queue`, since no application code can cause them or act on them by class: `FrameworkJobRegistrationError`, `LeaseThreadBootRefusedError`, `LeaseRenewalUnconfirmedError`, `LeaseKeeperMisuseError` and `QueueInstanceFileError`. They are met in command output or logs only, and each one's section says what to do when you meet it.

---

## The family bases

### `JobError`

| | |
|---|---|
| Import | `voltis/job` |
| Extends | `Error` |
| `code` | abstract: every concrete class carries its own stable literal, starting `job-` |
| Fires when | Never itself. It is the base to name in a mapping, or in `instanceof`, for every job error |

### `QueueError`

| | |
|---|---|
| Import | `voltis/queue` |
| Extends | `Error` |
| `code` | abstract: every concrete class carries its own stable literal, starting `queue-` |
| Fires when | Never itself. It is the base to name in a mapping, or in `instanceof`, for every queue error |

---

## Configuration and boot

These fail the boot, before the server accepts a request or a worker takes a job, except where a section says otherwise.

### `QueueConfigMissingError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-config-missing"` |
| Fields | `missingKey: string` |
| Fires when | A required key, `queue.default` or `queue.connections`, is absent as the Queue module registers. Every app ships `config/queue.ts`, so a missing key almost always means a missing file |

```
Required Queue config key 'queue.default' is not set. The Queue module needs a 'config/queue.ts' file in your app, exporting at least the default connection and the connection map. A new app made with 'bun create voltis' has a complete 'config/queue.ts', as does the starter in the Voltis repository: https://github.com/PointOneLabs/Voltis-Framework/blob/voltis@<version>/packages/create-voltis/template/config/queue.ts. Copy the missing setting from it, or the whole file if your app has none, then start the app again.
```

**Resolution:** restore `config/queue.ts`. No default stands in for it: an app that lost the file should not quietly run its jobs inside its requests. See [Connections and drivers — What the boot checks](./connections-and-drivers.md#what-the-boot-checks).

### `QueueConfigInvalidError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-config-invalid"` |
| Fields | `configKeyPath: string` — the exact key, such as `queue.connections.database.tables.jobs` |
| Fires when | A `queue.*` value is present but wrong: no connection declared, an unknown driver, a database connection with no `connection` name, a table name that is not an unquoted SQL identifier, a table name that another of the connection's tables, or another queue connection on the same database connection, already uses, `default` naming no configured connection, `defaultQueue` naming `voltis` or an unusable name, or a `jobs.*`, `worker.*` or `finishedJobs.*` value outside its domain. Also at boot when the default connection is a `database` one whose `connection` names no entry in `config/database.ts`, and when a `database` connection is first used in an application booted without the Database module |

```
Queue config value 'queue.connections.database.driver' is invalid: must be 'sync' or 'database'. Fix it in your app's 'config/queue.ts' and reboot.
```

```
Queue config value 'queue.connections.database.connection' is invalid: names 'primary', which config/database.ts does not declare. It declares: reporting. Fix it in your app's 'config/queue.ts' and reboot.
```

**Resolution:** the `configKeyPath` names the key to fix, and the message says what it must be.

### `ScheduleDefinitionError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-schedule-definition"` |
| Fields | `reason: ScheduleDefinitionReason` (a type from `voltis/queue`), `declaredBy: string` — the module's file, such as `modules/Reports/ReportsModule.ts` |
| Fires when | A module's `schedule()` hook, or an entry it declares, is refused. Every entry is checked at boot, so a mistake fails the boot rather than a run months later |

```
modules/Reports/ReportsModule.ts declared a schedule the queue refuses: for the entry of SendDailyReportJob, it was given no frequency, so it would never run. End the entry with one, such as .hourly(), .dailyAt("09:00") or .cron("0 9 * * *").
```

An entry the queue itself refuses carries the queue's own error as its `cause`, whose message ends the detail:

```
modules/Reports/ReportsModule.ts declared a schedule the queue refuses: the queue refused the entry of SendDailyReportJob: No queue connection named 'reports' is configured. Configured connections: sync, database.
```

| `reason` | Fires when |
|---|---|
| `unqueueable-job` | The queue refused the entry's job, as a push would refuse it: an [`InvalidJobClassError`](#invalidjobclasserror), a [`QueueOptionInvalidError`](#queueoptioninvaliderror), an [`UnknownQueueConnectionError`](#unknownqueueconnectionerror) or a [`JobPayloadError`](#jobpayloaderror), held as `cause` |
| `no-frequency` | The entry was given no frequency, so it would never run |
| `second-frequency` | The entry was given a frequency twice |
| `invalid-time` | A time of day, minute, weekday, day of the month or month is outside its range, or a list of them is empty or gives one twice |
| `invalid-expression` | A cron expression cannot be read |
| `invalid-timezone` | A time zone that is not a known IANA zone, or an entry naming none in an application whose `app.timezone` is not set |
| `second-timezone` | The entry was given a time zone twice |
| `no-future-run` | The expression never comes due, such as the 30th of February |
| `duplicate-entry` | The same job, payload, connection, frequency and time zone are declared twice, including one frequency written two ways |
| `async-schedule-hook` | A `schedule()` hook returned a promise. Registration closes once every hook has returned |
| `registration-closed` | A schedule kept past its module's hook is used after registration closed |
| `no-queue` | An entry in an application booted without the Queue module, where nothing would run it. An application booted the usual way always has it |

**Resolution:** fix the entry the message names. The builder and its rules are on [Scheduling](./scheduling.md#what-is-checked-at-boot).

A scheduled job class whose own dependencies the container cannot resolve fails the boot with the container's graph errors instead, naming the class and the parameter ([Service container — Boot-time validation](../core-concepts/service-container.md#boot-time-dependency-graph-validation)).

### `QueueWiringError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-wiring"` |
| Fields | `reason: QueueWiringReason` (a type from `voltis/queue`) |
| Fires when | The queue's own wiring is used out of order. The one reason application code can cause is `job-kernel-not-connected`: a job queued on a `sync` connection before the Queue module's `boot()` has connected the job runtime. In a booted app the framework modules boot before any userland module's `register()` hook runs, so only code that runs earlier can meet it, such as a userland module's `config()` hook |

```
A job was queued on a sync connection before the job runtime was connected. The Queue module connects it when the framework modules boot, which is before any userland module's register() hook runs, so only code that runs earlier, such as a userland module's config() hook, can queue a job too soon. Queue it from a register() hook, a boot() hook or later.
```

| `reason` | Fires when |
|---|---|
| `job-kernel-not-connected` | A job is queued on a `sync` connection, or a worker is created, before the Queue module's `boot()` has connected the job runtime |
| `job-kernel-already-connected` | The job runtime is connected a second time |
| `framework-jobs-already-connected` | The handle for the framework's own jobs is asked for a second time |
| `schedule-registration-already-opened` | Schedule registration is opened a second time |
| `schedule-registration-not-closed` | The schedule is read before every module's `schedule()` hook has run |

**Resolution:** queue from a module's `register()` hook or later, never from its `config()` hook. The other reasons are the framework's own seams, each called once per boot; application code calls none of them.

### `FrameworkJobRegistrationError`

| | |
|---|---|
| Import | Not exported: met in boot output and logs only |
| `code` | `"job-framework-registration"` |
| Fields | `jobName: string`, `reason: FrameworkJobRegistrationReason` |
| Fires when | A framework module registers one of the framework's own jobs wrongly. Only the framework's own code registers them, so an application never causes it |

```
The framework job '<job>' cannot be registered: <why> This is a bug in Voltis itself, not in your application, so there is nothing to change in your code. Please report it to the Voltis maintainers, with this message.
```

| `reason` | The message says |
|---|---|
| `not-a-job` | `its class does not extend Job.` |
| `invalid-name` | `its name must be a plain class name, since a worker reads the job's name back off its key.` |
| `duplicate-name` | `another framework job is already registered under that name.` |
| `duplicate-class` | `its class is already registered.` |
| `no-transient-factory` | `its class has no transient framework factory on the container. Register one with registerFrameworkTransientFactory() first, so each attempt gets a fresh instance.` |
| `exception-handler-not-registered` | `the exception handler its class names has no framework factory on the container. Register one first, so the handler can be built in a built app as it is in development.` |

**Resolution:** report it to the Voltis maintainers with the message.

---

## Queueing

A push checks everything before anything is stored or run, so a mistake surfaces in the code that queued the job, the same under the `sync` driver in development as under the `database` driver in production. A queued listener is checked the same way as it is registered at boot, where the events system wraps the queue's error in a `ListenerRegistrationError` of reason `unqueueable-listener`, and a schedule entry is checked at boot, wrapped in a [`ScheduleDefinitionError`](#scheduledefinitionerror) of reason `unqueueable-job`. What may be queued, and how, is on [Queueing](./queueing.md).

### `InvalidJobClassError`

| | |
|---|---|
| Import | `voltis/job` |
| `code` | `"job-class-invalid"` |
| Fields | `className: string`, `reason: InvalidJobClassReason`, `role: "job" \| "listener" \| "event"` — the part the class was to play: a job, a queued listener, or the class of an event queued for one |
| Fires when | A class cannot take part in queued work: at a push, at boot for a queued listener or a scheduled job, at a dispatch for the event a queued listener hears, and at a run, for a class a worker loads by the key on a row |

The message names the class and its part, `cannot run as a job`, `cannot run as a queued listener` or `cannot be queued for a listener`, then why:

```
'RenderInvoicePdfJob' cannot run as a job: another class under modules/ or shared/ has the same name, and a worker could not tell which one to load. Rename one of them.
```

| `reason` | Fires when | Resolution |
|---|---|---|
| `not-a-job` | The class does not extend `Job` | Extend the app's `@shared/Application/Jobs/Job` |
| `not-a-listener` | At a run, a queued listener's key loads a class that does not extend `Listener`, or declares no `handle()` | Restore the listener class the key names |
| `not-an-event` | At a run, the event a delivery carries is not an application event | Queue a listener only for application events |
| `not-transient` | The class is bound as a singleton or request-scoped. A job's payload and context live on its instance, so each attempt needs a fresh one | Remove the binding |
| `ambiguous` | In development, another class under `modules/` or `shared/` has the same name. Development finds a class by its name; a production build finds it by identity, so there the same two classes are accepted | Give job classes, queued listeners and their events names that are unique across modules ([Jobs](./jobs.md#class-names-across-modules)) |
| `unexported` | The class's file does not export it, so a production build would not register it | Declare it as `export class` |
| `unscanned` | The class is not among those the container scanned from `modules/` and `shared/` (in a production build, among those the build registered), so a worker could not find it again | Declare it in a file under `modules/` or `shared/` |
| `unreadable-handle-parameters` | At a run, the class inherits a `handle()` that takes parameters, and the container reads parameters only off a class's own methods | Declare `handle()` on the class itself |
| `framework-handle-parameters` | At a run, one of the framework's own jobs declares a `handle()` with parameters, which nothing could inject | The framework's own; report it |
| `not-a-framework-job` | Framework code queued or scheduled a class as one of its own jobs that is not registered as one | The framework's own; report it |

A refusal at a run is an ordinary failed attempt, which goes through the job's exception chain.

### `JobPayloadError`

| | |
|---|---|
| Import | `voltis/job` |
| `code` | `"job-payload-invalid"` |
| Fields | `path: string` — where in the payload or the event, such as `payload.user.tags[2]` or `OrderShippedEvent.order`, never the value; `reason: JobPayloadRefusalReason`; `kind` — `"job"` for a job's payload, `"listener"` for an event queued for a listener |
| Fires when | A job's payload, or an event bound for a queued listener, holds what the queue cannot carry, at the push, or at the dispatch for an event, before any of its listeners runs. The reasons marked *on the way back* are met at a run, when a worker reads a stored payload; `dangerous-key` can be met either way |

```
A job's payload cannot carry payload.invoice: it is a class instance. Carry plain data, such as a value object's own value, and rebuild the object inside the job.
```

For an event, the message begins `An event queued for a listener cannot carry`, and the advice says `inside the listener`.

| `reason` | The message says |
|---|---|
| `undefined` | `it is undefined. Leave the key out, or use null.` |
| `not-finite` | `it is NaN or an infinity, which JSON cannot hold.` |
| `bigint` | `it is a bigint, which JSON cannot hold. Send it as a string.` |
| `date` | `it is a Date. Send an Instant instead.` |
| `collection` | `it is a Map or a Set. Send an array or a plain object instead.` |
| `function` | `it is a function.` |
| `symbol` | `it is a symbol.` |
| `class-instance` | `it is a class instance. Carry plain data, such as a value object's own value, and rebuild the object inside the job.` |
| `request-owned` | `it is an object the ORM handed out, which belongs to the request that read it. Carry its id and load it inside the job, or carry a plain copy from copyOf().` |
| `cycle` | `it refers back to itself.` |
| `too-deep` | `it is nested too deeply to store.` More than 512 levels |
| `sparse-array` | `it is an array with holes, which JSON would turn into nulls.` |
| `array-property` | `it is an array with properties of its own beside its elements, which JSON would drop.` |
| `symbol-key` | `it has a symbol key, which JSON would drop.` |
| `accessor` | `it is a getter or a setter. Send the value itself.` |
| `lone-surrogate` | `it holds a lone surrogate, half of a UTF-16 pair, which has no UTF-8 form.` |
| `nul` | `it holds a NUL character, which the database cannot store in a document.` |
| `dangerous-key` | `it has a prototype-polluting key, an own __proto__ or a constructor.prototype.` |
| `reserved-key` | `it uses a key reserved for tagging temporal values.` The key is `$voltis` |
| `unknown-tag` | *On the way back:* `it has a tag this code does not know, so a newer process may have queued it.` |
| `malformed-temporal` | *On the way back:* `it is a temporal value this code cannot read.` |
| `malformed-event` | *On the way back:* `it is not in the form the queue stores an event in, so other code wrote it or it was edited by hand.` |

**Resolution:** carry plain data: ids, strings, numbers, booleans, `null`, arrays, plain objects, and the datetime values `Instant`, `LocalDateTime`, `LocalDate` and `LocalTime`. Look rows up inside the job ([Queueing](./queueing.md#what-a-payload-may-hold)). A refusal on the way back is an ordinary failed attempt: during a rolling deploy, a newer worker can read what an older one cannot.

### `QueueOptionInvalidError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-option-invalid"` |
| Fields | `className: string`, `kind` — `"job"`, `"framework"` for one of the framework's own jobs, or `"listener"`; `option: string` — the option's name |
| Fires when | A job or a queued listener is queued with, or declares, an option outside its domain, or options that contradict each other: a `queue` that is empty, holds whitespace, commas, control or invisible formatting characters, or is `voltis`; a `delay`, `timeout` or `backoff` that is not of a fixed length or is out of range; a `maxAttempts` that is not a whole number in range; an `onLeaseLost` that is not a `LeaseLost` value; a `runOnce` that is not a boolean, or one contradicted by `maxAttempts` or `onLeaseLost`; or a wait that would end after 13 September 275760, the latest time the queue can store |

```
Job 'SendOrderReceiptJob' cannot be queued: its 'maxAttempts' option must be a whole number from 1 to 2147483646.
```

A value the class declares is marked as such, so you never look for it in the call:

```
Job 'ChargeCardJob' cannot be queued: its 'maxAttempts' option (declared on its class) contradicts runOnce, which allows one attempt. Remove one of them.
```

For a queued listener, the message begins `Listener '<listener>' cannot run on the queue`. **Resolution:** fix the option the message names, on the call or the class. The options and their domains are on [Queueing](./queueing.md#options).

### `InvalidBackoffError`

| | |
|---|---|
| Import | `voltis/job` |
| `code` | `"job-backoff-invalid"` |
| Fields | none of its own |
| Fires when | `Backoff.fixed()` or `Backoff.exponential()` is given values it cannot honour, wherever the backoff is built: a job class's static (as its file loads), a call's options, or `config/queue.ts` (as the config loads, which fails the boot) |

```
Invalid backoff: upTo must be at least as long as from.
```

The details it gives a caller: `from must be longer than zero, since doubling zero never grows.`, `upTo must be at least as long as from.`, and, for `every`, `from` or `upTo`, that the value `must be a Duration.`, `must have a fixed length, so not months or years.`, or `must be a non-negative, whole number of milliseconds.` Its other details are the queue checking a backoff stored on a job's row; a row whose backoff cannot be read is failed as an [`InvalidJobRowError`](#invalidjobrowerror).

**Resolution:** pass `Duration` values of a fixed length, with `upTo` at least `from`.

### `UnknownQueueConnectionError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-unknown-connection"` |
| Fields | `connectionName: string` — as it was given; `configuredConnectionNames: readonly string[]` |
| Fires when | A call, a job class or a queued listener names a connection `queue.connections` does not declare, at the push or, for a queued listener or a schedule entry, at boot; and when a queue command's `--connection` names one |

```
No queue connection named 'reports' is configured. Configured connections: sync, database.
```

A name can come from the command line, so the message writes every character a queue name cannot hold as an escape, such as `\u{000A}` for a line break: a stray space or an invisible character in a mistyped name shows.

**Resolution:** fix the name, or declare the connection in `config/queue.ts` ([Connections and drivers](./connections-and-drivers.md#several-connections)).

### `QueuePushInManualTransactionError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-push-in-manual-transaction"` |
| Fields | `className: string`, `kind` — `"job"`, `"framework"` or `"listener"` |
| Fires when | A job, or a delivery to a queued listener, is queued while a `beginTransaction()` handle is open anywhere in the request. A handle is not ambient, so nothing can tell whether the calling code is part of its transaction, and a job running at once could block on its locks. Handles are tracked per request, so outside any request scope an open handle cannot be seen, and nothing is refused |

```
Job 'SendOrderReceiptJob' cannot be queued while a beginTransaction() handle is open in the request: nothing can tell whether it should stand or fall with it. Settle the handle first, or use db().transaction(...), whose queued work stands or falls with it.
```

For a queued listener, the message begins `A delivery to the queued listener '<listener>' cannot be queued`. **Resolution:** commit or roll back the handle first, or use a callback transaction ([Queueing](./queueing.md#what-the-transactions-refuse)).

### `QueueClosedError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-closed"` |
| Fields | `className: string`, `kind` — `"job"`, `"framework"` or `"listener"` |
| Fires when | A job, or a delivery to a queued listener, is queued after the Queue module's shutdown hook has closed the queue. Modules' and the app's own shutdown hooks run before that and can still queue, so anything later comes from work that outlived the shutdown |

```
Job 'SendOrderReceiptJob' cannot be queued: the application has shut down its queue. Await the work that queues jobs and dispatches events before the application shuts down, or queue them from a module's shutdown() hook.
```

For a queued listener, the message begins `A delivery to the queued listener '<listener>' cannot be queued`. **Resolution:** await the work that queues before shutdown reaches it.

### `SyncJobDepthExceededError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-sync-job-depth-exceeded"` |
| Fields | `maximumDepth: number` — 100; `recentJobNames: readonly string[]` — the ten most recent jobs in the chain, oldest first |
| Fires when | Jobs on a `sync` connection, each queueing the next inside the call, nest past 100 levels. Such a chain is almost always a cycle. Every `await` resets the call stack, so the cycle would never overflow it, and each job runs in a clean async context, so the event dispatcher's own depth limit cannot see a cycle that passes through a listener |

```
A chain of jobs on a sync connection, each queueing the next, passed 100 levels, which is almost always a cycle. The most recent jobs, oldest first: PingJob → PongJob → PingJob → PongJob → PingJob → PongJob → PingJob → PongJob → PingJob → PongJob. Break the cycle. A worker has no such limit, since each job it runs was queued, not called.
```

**Resolution:** break the cycle the names show ([Connections and drivers](./connections-and-drivers.md#the-sync-driver)).

---

## Running

These end an attempt, or a job. A failed attempt goes through the job's exception chain, the job's own `exceptionHandler`, then the `JobKernel`'s mappings, then the framework's default, which retries while the job has attempts left and then fails it ([Failures and retries](./failures-and-retries.md#the-exception-chain)). `JobWorkerLostError` and `InvalidJobRowError` never pass through that chain. An [`InvalidJobClassError`](#invalidjobclasserror) or a [`JobPayloadError`](#jobpayloaderror) can end an attempt too, when a worker cannot load or read what a row names.

### `JobTimedOutError`

| | |
|---|---|
| Import | `voltis/job` |
| `code` | `"job-timed-out"` |
| Fields | `jobName: string`, `timeoutMs: number` |
| Fires when | An attempt passes its timeout. It is the attempt's failure, and goes through the exception chain like a thrown error, the job's own handler included. The job's code is told through `this.context.signal`, whose `reason` is this error, and the attempt's scope has ended, so any ORM work its code attempts afterwards is refused. A `failed()` hook that passes its deadline has its signal aborted with it too, and an error line on the `Queue` channel says the job's failure stands |

```
Job 'RenderReportJob' passed its timeout of 300000ms.
```

**Resolution:** stop work when `this.context.signal` aborts, raise the job's `timeout`, or split the work into smaller jobs. What happens to a job whose code ignores the signal, and the deadline the lease thread enforces, are on [Workers — Timeouts](./workers.md#timeouts).

### `JobClassNotFoundError`

| | |
|---|---|
| Import | `voltis/job` |
| `code` | `"job-class-not-found"` |
| Fields | `classKey: string` — the key on the row, such as `modules/Reports/Application/Jobs/RenderReportJob.ts#RenderReportJob`, or `voltis#<Name>` for one of the framework's own jobs; `role: "job" \| "listener" \| "event"` |
| Fires when | A worker takes queued work whose key loads no class in its process: the class moved or was renamed after the work was queued, or the worker runs older code than the process that queued it |

```
No job class is known for 'modules/Reports/Application/Jobs/RenderReportJob.ts#RenderReportJob'. The class may have moved or been renamed since the work was queued, or this worker may be running older code than the process that queued it.
```

For a queued listener, it says `No queued listener class is known for`, and for the event a delivery carries, `No event class is known for`.

It is an ordinary failed attempt, so it is retried while the job has attempts left: during a rolling deploy, a newer worker runs the job on a later attempt. Nothing of the job could be prepared, so its own `exceptionHandler` does not run, and the `JobKernel`'s mappings are the first layer to see it.

**Resolution:** during a deploy, nothing. After moving or renaming a job class, the jobs waiting under the old key fail with it, each using an attempt, so let the queue drain before such a move ([Jobs](./jobs.md#moving-or-renaming-a-job-class)).

### `InvalidJobOutcomeError`

| | |
|---|---|
| Import | `voltis/job` |
| `code` | `"job-outcome-invalid"` |
| Fields | none of its own |
| Fires when | `JobOutcome.retry(after)` is given a wait it cannot honour: not a `Duration`, a `Duration` in months or years, or a negative or fractional number of milliseconds |

```
Invalid job outcome: a retry's wait must have a fixed length, so not months or years.
```

Thrown inside a handler's `render()`, it is that handler's crash, not the job's failure: the crash is logged on the `Queue` channel and never replaces the job's own failure, on which the next layer of the chain decides, the `JobKernel`'s mappings after a job's own handler, and the framework's default after a mapping.

**Resolution:** pass a `Duration` of a fixed length that is not negative, such as `Duration.ofMinutes(5)`.

### `JobWorkerLostError`

| | |
|---|---|
| Import | `voltis/job` |
| `code` | `"job-worker-lost"` |
| Fields | `jobName: string`, `reason: WorkerLossReason` (a type from `voltis/job`) |
| Fires when | A job will not run again because the worker running it was lost or stopped before the job finished. A worker is lost when it crashes, is killed or lets its lease lapse: the next worker to take the job then fails it without running it. A worker that stops a job's attempt itself, when its drain runs out of time or it is told to stop at once, fails the job in the same way for the `lease-lost` and `run-once-started` reasons. It is never thrown: it is the error the job's `failed()` hook receives and the failed jobs table records, and the worker logs its message as a warning. It never passes through the exception chain, so no exception handler sees it |

| `reason` | Fires when | `failure_kind` |
|---|---|---|
| `attempts-used` | The worker running the job's last attempt was lost | `outcome-unknown` |
| `lease-lost` | The job declares `LeaseLost.Fail`, and its worker was lost, or its worker's stop ended the attempt while the job's code went on running | `outcome-unknown` |
| `run-once-started` | A `runOnce` job had started when its worker was lost, or when its worker's stop ended the attempt | `outcome-unknown` |
| `run-once-reclaims-used` | A `runOnce` job that never started was reclaimed from lost workers more than five times | `failed` |

The message says whether the job may have done its work:

```
The worker running the last attempt of job 'ImportCatalogueJob' was lost before the attempt finished, so the job may have done its work. It has no attempts left.
```

```
The worker running job 'ImportCatalogueJob' was lost or stopped before the attempt finished, so the job may have done its work. It declares LeaseLost.Fail, so it does not run again.
```

```
The worker running job 'ChargeCardJob' was lost or stopped after the job started, so the job may have done its work. It runs once, so it does not run again.
```

```
Job 'ChargeCardJob' runs once, and every worker that took it was lost before it started, so it never ran. It is left for someone to retry.
```

**Resolution:** check what the job did before running it again: for every reason but `run-once-reclaims-used`, it may have finished its work. `this.context.jobId` is the key to check by in `failed()`. `queue:retry` puts the job back, with `--force` for a `runOnce` job ([Failures and retries](./failures-and-retries.md#when-a-worker-is-lost), [Inspecting the queue](./inspecting-the-queue.md#queueretry)).

### `InvalidJobRowError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-invalid-job-row"` |
| Fields | `connectionName: string`, `jobId: string`, `problem: string` — names the columns, never their values |
| Fires when | A worker takes a job row whose columns hold values outside their domains, which only someone editing the row could have done. No deploy can fix a bad column, so the worker moves the row straight to the failed jobs table, as `failed`, with this error, with the attempt its reservation counted and running no hook, and logs the message at error level on the `Queue` channel. It never passes through the exception chain |

```
Job '<job id>' on queue connection 'database' cannot run. The row holds values outside their domains in: max_attempts, backoff.
```

**Resolution:** find what edits the jobs table by hand, and stop it. Nothing in the row can be trusted, so queue the work again from code if it is still needed.

### `failure_kind` and `JobFailureKind`

Every row in the failed jobs table records how the job came to fail in its `failure_kind` column, and the class of the error in `error_class`. `voltis/queue` exports the values as `JobFailureKind`, for a dashboard or an alert that reads the column:

| `JobFailureKind` | `failure_kind` | Means |
|---|---|---|
| `JobFailureKind.Failed` | `failed` | The job failed and will not run again unless someone retries it: an error ended its last attempt, a handler returned `JobOutcome.fail()`, a `runOnce` job never started after too many reclaims, or its row could not be run |
| `JobFailureKind.OutcomeUnknown` | `outcome-unknown` | Its worker was lost after the job may have started, so it may have done its work. It will not run again unless someone retries it |

`queue:failed --unknown` lists the `outcome-unknown` jobs alone ([Inspecting the queue](./inspecting-the-queue.md#queuefailed)).

---

## Workers and the lease thread

A worker checks its connection, its tables and its lease thread before it takes a job. A failure there ends `queue:work` with exit code `1` and the message on standard error; under the supervisor, the worker's output goes to `storage/logs/queue-console.log`, and `queue:start` or `queue:restart` shows the end of that file in its report. A worker that cannot reach the database is the exception: it logs each failed try and waits for the database rather than exiting ([Workers — Database outages](./workers.md#database-outages)).

### `QueueDriverNotWorkableError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-driver-not-workable"` |
| Fields | `connectionName: string`, `workableConnections: readonly string[]` — the configured `database` connections |
| Fires when | `queue:work`, `queue:install-tables`, `queue:failed`, `queue:retry` or `queue:stats` is run against a `sync` connection, named by `--connection` or the default one. A `sync` connection runs its jobs inside the process that queues them, so it has no worker, tables or job history |

```
Queue connection 'sync' runs its jobs inside the process that queues them, so it has no worker, tables or job history. Use one of: database, by setting QUEUE_CONNECTION or passing --connection.
```

With no `database` connection configured, the message ends `None is configured in config/queue.ts.` instead. **Resolution:** pass `--connection` naming a `database` connection, or set `QUEUE_CONNECTION` ([Connections and drivers](./connections-and-drivers.md#the-sync-driver)).

### `QueueTablesMissingError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-tables-missing"` |
| Fields | `connectionName: string`, `tableNames: readonly string[]` |
| Fires when | A `database` connection's tables do not exist: as a worker starts or `queue:work --check` runs, as `queue:failed`, `queue:retry` or `queue:stats` opens the history, at a push, and when a table disappears under a running worker, which ends it. A push cannot tell which table is missing, so it names every table of the connection |

```
Queue connection 'database' is missing one or more of its tables: jobs, failed_jobs. Create them with 'queue:install-tables --connection=database', adding '--print' to see the SQL.
```

**Resolution:** run the command the message gives ([Connections and drivers](./connections-and-drivers.md#installing-the-tables)).

### `QueueTableMismatchError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-table-mismatch"` |
| Fields | `connectionName: string`, `schemaName: string`, `tableName: string`, `relationKind: string` (`table`, or `view`, `sequence` and the like), `missingColumns: readonly string[]` (none for a relation that is not a table) |
| Fires when | One of a `database` connection's table names reaches, on the connection's search path, a table that lacks the queue's columns, or a relation that is not a table: an app's own `jobs` table is the usual cause. Met as a worker starts, by the history commands, and by `queue:install-tables`, which changes nothing |

```
Queue connection 'database' cannot use 'public.jobs', which its table name 'jobs' reaches on the search path: it is not in the shape queue connection 'database' needs, since it lacks the columns <columns>. Nothing was changed. Bring the table back to that shape, which 'bun voltis queue:install-tables --connection=database --print' shows, give queue connection 'database' another table with the setting queue.connections.database.tables.jobs, or drop 'public.jobs' and run 'bun voltis queue:install-tables --connection=database' again, which loses the rows it holds.
```

The message names the table with the schema it was found in, so a `drop` it advises reaches that table and no other. When that schema is not the one an install creates tables in, the message says so, and why nothing is created: a table created ahead of it on the search path would be reached instead of it by every statement naming it without a schema, the app's own among them. For a view or another relation that is not a table, it advises removing or renaming it, or another table name.

**Resolution:** give the queue another name for that table in `config/queue.ts`, as the message says, then run `queue:install-tables`; or, when the table is the queue's own from an older install, bring it back to the shape `--print` shows.

### `QueueStoreUnreachableError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-store-unreachable"` |
| Fields | `connectionName: string`, `storeConnectionName: string \| null` — the database connection the queue keeps its jobs on; `reason: string` — the message of the failure, which is its `cause` |
| Fires when | `queue:work --check`, which `queue:restart` runs before it stops the running workers, cannot reach the database a connection keeps its jobs in. A worker started then would not fail: it would take no jobs and keep trying, so the check fails at once instead |

```
The check of queue connection '<connection>' could not reach database connection '<database connection>', where it keeps its jobs, so it could not check the connection's tables: <reason> A worker started on this connection now would not fail: it would take no jobs, and keep trying to reach the store, logging each failed try, until it can. Check that the database is running and reachable from this host, and that its settings in config/database.ts are correct.
```

**Resolution:** as the message says. A deploy that runs the check as a step stops here, with the old workers still running ([The supervisor](./supervisor.md#queuerestart)).

### `LeaseThreadStartError`

| | |
|---|---|
| Import | `voltis/queue` |
| `code` | `"queue-lease-thread-start-failed"` |
| Fields | `connectionName: string`, `reason: string` |
| Fires when | A worker's lease thread does not start, as the worker starts or `queue:work --check` runs, so the worker takes no job: without the thread, a job that blocks its process could lose its lease to another worker while it still runs. The thread could not open its own connection to the database, threw or exited before it was ready, or did not report ready within 30 seconds |

```
The worker for queue connection '<connection>' could not start the thread that keeps its jobs' leases, so it takes no job: <reason>
```

**Resolution:** the `reason` says what went wrong. A database the thread cannot reach is fixed as the database is; a thread refused for the app's entry file ends with the message of [`LeaseThreadBootRefusedError`](#leasethreadbootrefusederror). The lease thread is on [Workers](./workers.md#the-lease-and-the-lease-thread).

### `LeaseThreadBootRefusedError`

| | |
|---|---|
| Import | Not exported: met in command output and logs only, at the end of a `LeaseThreadStartError`'s message |
| `code` | `"queue-lease-thread-boot-refused"` |
| Fields | none of its own |
| Fires when | A worker's lease thread tries to boot the application. The thread re-runs the entry file that started the worker, and that file must hand the thread over before it boots anything; an entry that boots the application itself, through `boot()` or `bootForCommand()`, would load every module a second time inside the worker, and could start a second HTTP server. Refused before any config or module loads and before any port is bound |

```
A queue worker's lease thread tried to boot the application, and was refused. The thread re-runs the entry file that started the worker, and that file must hand the thread over before it boots anything; otherwise the thread would load every module again, and could start a second HTTP server. Call `app.runFromCommandLine()` from the entry file, or start the worker with `bun voltis queue:work`: both hand the thread over first.
```

**Resolution:** hand the whole command-line sequence to `runFromCommandLine()`, as every new app's entry does:

```typescript
// main.ts
import { createApplication } from '@bootstrap/App';

const app = createApplication(import.meta.dir);

process.exit(await app.runFromCommandLine());
```

It hands a lease thread over before anything boots, and otherwise boots, dispatches and shuts down as a hand-written sequence would. Entry files are on [Workers](./workers.md#entry-files).

### `LeaseRenewalUnconfirmedError`

| | |
|---|---|
| Import | Not exported: met in a worker's log only |
| `code` | `"queue-lease-renewal-unconfirmed"` |
| Fields | `jobId: string` |
| Fires when | A lease renewal ran, but the database reported no count of the rows it changed, so whether the lease was renewed is not known. The lease thread treats it as a failed renewal, never as a lost lease, and tries again at the next renewal. The worker logs a warning on the `Queue` channel, `The lease on job '<job>' (<job id>) could not be renewed`, with this message as its reason |

```
The lease on job '<job id>' was sent for renewal, but the database reported no count of the rows the renewal changed, so whether the lease was renewed is not known.
```

**Resolution:** none for one renewal. A lease whose renewals keep failing lapses as any lease does, and another worker may then take the job, so a warning that repeats is worth reporting to the Voltis maintainers, with the database server and anything between the worker and it.

### `LeaseKeeperMisuseError`

| | |
|---|---|
| Import | Not exported: met in command output and logs only |
| `code` | `"queue-lease-keeper-misuse"` |
| Fields | `reason` — `thread-started-twice`, `thread-start-after-failure`, `thread-start-after-close`, `second-lease`, `thread-not-running` or `deadline-while-lease-kept` |
| Fires when | The queue worker asks its lease keeper for something the keeper's rules forbid, such as keeping two jobs' leases at once. Only the worker drives the lease keeper, so an application never causes it |

Each message says what was asked, what state the keeper was in, why that is refused and what was left undone, then ends with the request to report it:

```
The queue worker asked its lease keeper to keep the lease on job '<job>' (<job id>) while it was still keeping the lease on job '<kept job id>'. A worker runs one job at a time, so it keeps one lease at a time: keeping both would leave the first job's lease being renewed after that job had settled. The second job was not run, and its lease will lapse, so another worker can take it. This is a bug in Voltis itself, not in your application, so there is nothing to change in your code. Please report it to the Voltis maintainers, with this message.
```

**Resolution:** report it to the Voltis maintainers with the message.

---

## The supervisor's commands

`queue:start`, `queue:stop`, `queue:restart` and `queue:status` run without booting the app. Beside `QueueInstanceFileError`, `queue:start` and `queue:restart` report what stopped a worker from starting, from the worker's own output in `storage/logs/queue-console.log`: most often one of the worker errors on this page. Their exit codes and reports are on [The supervisor](./supervisor.md#exit-codes).

### `QueueInstanceFileError`

| | |
|---|---|
| Import | Not exported: met in command output and logs only |
| `code` | `"queue-instance-file-unusable"` |
| Fields | `file: "lock" \| "status-file"`, `path: string` — absolute; `problem` — `not-a-file`, with what was `found` there, or `unreadable`, with the filesystem's `reason` |
| Fires when | One of the supervisor's instance files, its lock `storage/framework/queue.pid` or its status file `storage/framework/queue.status.json`, cannot be used: something other than a regular file, such as a directory, is at its path, or the filesystem refuses to read it. Neither tells whether a supervisor or its workers are running, so `queue:status`, `queue:stop` and `queue:restart` stop with this error before they signal anything, and `queue:start` will not start a supervisor that could not write the files. A running supervisor whose status file becomes unwritable logs this error and keeps running |

```
The queue supervisor's lock cannot be used: '<path>' holds a directory where the lock should be, so queue:status, queue:stop, queue:restart and queue:start cannot read it, and a queue supervisor cannot write it. Remove what is at '<path>', then run the command again: a queue supervisor writes its lock itself when it starts.
```

```
The queue supervisor's status file at '<path>' cannot be read: <reason>. Check that this user can read the file and the directories above it, then run the command again.
```

**Resolution:** as the message says. `queue:stop` reports a status file it cannot read after the supervisor has stopped in its own words, and keeps the instance files ([The supervisor](./supervisor.md#queuestop)).

---

## Errors other modules raise for queued work

| Error | When it concerns queued work | Where it is documented |
|---|---|---|
| `EventPayloadError` | An event with listeners, a queued listener among them, holds an object the ORM handed out | [Events errors](../events/errors.md#eventpayloaderror) |
| `QueuedDomainEventError` | A domain event reaches a queued listener registered for a class it extends | [Events errors](../events/errors.md#queueddomaineventerror) |
| `ListenerRegistrationError` | A queued listener is refused at boot: `queued-domain-event`, `no-queued-delivery`, or `unqueueable-listener`, whose `cause` is one of the queue's errors on this page | [Events errors](../events/errors.md#listenerregistrationerror) |
| `TransactionSettledError` | With `work` of `queue push`: work a transaction started and did not await queued a job after the transaction settled. Nothing is stored or run | [Database errors](../database/errors.md#transactionsettlederror) |
| `SavepointScopeConflictError` | A job or a delivery queued by work a savepoint scope started and did not await, once that scope rolled back (`scope-ended`); or, on the `database` driver, where a push is a statement in the transaction, a push from outside an open scope, such as a `Promise.all` sibling (`outside-open-scope`) | [Database errors](../database/errors.md#savepointscopeconflicterror) |
| `RequestScopeEndedError` | A job or a delivery queued from work that outlived its request. Its message begins `The push of job '<job>'` | [Events errors](../events/errors.md#requestscopeendederror) |
| `UnitOfWorkUnavailableError` | A job's code that went on running after its attempt ended, as a timed-out attempt's can, uses its unit of work (`scope-ended`) | [Database errors](../database/errors.md#unitofworkunavailableerror) |
| `GlobalServiceNotBoundError` | The `Queue` facade or the `queue()` helper is used before the application has booted. `this.queue()` on a base queues nothing instead | [Facades and helpers](../core-concepts/facades-and-helpers.md) |

---

## Catching both families

`JobError` and `QueueError` are the bases to name in an exception-handler mapping. One `JobExceptionHandler` mapped to both in `bootstrap/JobKernel.ts` receives every job error and queue error a job's attempt fails with, current and future subclasses alike, through prototype-chain dispatch, while a more specific mapping you add wins ([Exception handling — Dispatch rule](../core-concepts/exception-handling.md#dispatch-rule-closest-registered-ancestor-wins)).

What such a mapping sees:

- `JobTimedOutError`, as an attempt's failure.
- `JobClassNotFoundError`, and an `InvalidJobClassError` or a `JobPayloadError` met when a worker cannot load or read what a row names. Nothing of the job could be prepared, so a job's own `exceptionHandler` does not run, and the mapping is the first layer.
- A refusal from a push the job's own code made: a `QueueOptionInvalidError`, an `UnknownQueueConnectionError`, a `JobPayloadError` and the rest.
- The same for a queued listener's delivery, which has no `exceptionHandler` of its own, and for the framework's own jobs, whose failures go through the app's `JobKernel` mappings too.

What it does not see:

- `JobWorkerLostError` and `InvalidJobRowError`, which never pass through the exception chain.
- `InvalidJobOutcomeError`, which is a handler's own crash.
- Refusals at boot, which fail the boot.
- A refusal at a push from a request or a command, which is thrown to that code: map the same bases on the `HttpKernel` or the `ConsoleKernel` to decide for those.
- A worker's or a queue command's own failures, which belong to the console channel: `queue:install-tables` meets the app's `ConsoleKernel` mappings first, and every other queue command only the console's default handler ([Console — Exception handling](../console/exception-handling.md#the-chain)).

A handler that keeps the stable code in the log, warns rather than errs on a class a worker could not find during a rolling deploy, and fails a job at once when its own code queued work with an option outside its domain:

```typescript
// shared/Application/Jobs/Exceptions/QueueFailureJobExceptionHandler.ts
import { ExceptionReport } from 'voltis/exceptions';
import { JobClassNotFoundError, JobError, JobExceptionHandler, JobOutcome } from 'voltis/job';
import type { JobContext } from 'voltis/job';
import { QueueError, QueueOptionInvalidError } from 'voltis/queue';

export class QueueFailureJobExceptionHandler extends JobExceptionHandler
{
    public override report(error: unknown, context: JobContext): ExceptionReport
    {
        // During a rolling deploy, an older worker can take a job only newer
        // code knows. A newer worker runs it on a later attempt, so this
        // attempt's failure is worth a warning rather than an error.
        if (error instanceof JobClassNotFoundError)
        {
            return ExceptionReport.warn(error.message, { code: error.code });
        }

        // The framework adds the job, its attempt, its queue and its worker
        // to every entry, so the report carries the failure itself.
        if (error instanceof JobError || error instanceof QueueError)
        {
            return ExceptionReport.error(error.message, { code: error.code, stack: error.stack });
        }

        return super.report(error, context);
    }

    public override async render(error: unknown, _context: JobContext): Promise<JobOutcome | null>
    {
        // The job's own code queued work with an option outside its domain,
        // and every attempt would queue it the same way, so a retry cannot
        // succeed.
        if (error instanceof QueueOptionInvalidError)
        {
            return JobOutcome.fail();
        }

        // Everything else keeps the framework's default: retried while the
        // job has attempts left, then failed.
        return null;
    }
}
```

mapped once on the job kernel:

```typescript
// bootstrap/JobKernel.ts
import { JobError, JobKernelDefinition } from 'voltis/job';
import type { JobExceptionHandlerMapping } from 'voltis/job';
import { QueueError } from 'voltis/queue';

import { QueueFailureJobExceptionHandler } from '@shared/Application/Jobs/Exceptions/QueueFailureJobExceptionHandler';

export class JobKernel extends JobKernelDefinition
{
    protected override readonly exceptionHandlers: readonly JobExceptionHandlerMapping[] = [
        { exceptions: [JobError, QueueError], handler: QueueFailureJobExceptionHandler },
    ];
}
```

Returning `null` from `render()` leaves the decision to the framework's default, and what `report()` returns is the failure's one log entry, since the default never reports a failure a handler has reported. The layers, the outcomes and the default are on [Failures and retries](./failures-and-retries.md#the-exception-chain).

---

## Names in production builds

A minifier renames classes, so nothing here reads a class's name from `.name` alone. How each name is found:

- **The errors' own names.** Every class on this page declares a `displayName` and sets its `name` in its constructor, so `JobTimedOutError` reads as itself in a log line, in a command's output and in the failed jobs table's `error_class` column, minified or not. A mapping matches by class identity, never by name, and `code` is a string, so both hold in a build.
- **The jobs, listeners and events a message names.** A name read from the key a job was queued under, or from the class metadata the container scanned, is the name as written in the source, since a key ends in the class's declared name. That covers every message from a run, and most from a push.
- **Where neither applies:** at a push, a class the scan does not know (`unscanned`, `ambiguous`), one that is not a job (`not-a-job`) or one bound with the wrong lifetime (`not-transient`), and the job named in a `ScheduleDefinitionError` of reason `unqueueable-job`. The name then comes from a static `displayName` the class declares, and otherwise from its runtime name, which a minifier may have shortened. These refusals are met while writing the code, under development's readable names, far more often than in a build.
- **`error_class` for an application's own exception** comes from the container's class metadata first, so a scanned exception class is recorded as written; otherwise from its `displayName`, then its runtime name.

[Production builds](../deployment/production-builds.md) has the wider rules.

---

## Codes

| `code` | Class | Import |
|---|---|---|
| `job-backoff-invalid` | `InvalidBackoffError` | `voltis/job` |
| `job-class-invalid` | `InvalidJobClassError` | `voltis/job` |
| `job-class-not-found` | `JobClassNotFoundError` | `voltis/job` |
| `job-framework-registration` | `FrameworkJobRegistrationError` | not exported |
| `job-outcome-invalid` | `InvalidJobOutcomeError` | `voltis/job` |
| `job-payload-invalid` | `JobPayloadError` | `voltis/job` |
| `job-timed-out` | `JobTimedOutError` | `voltis/job` |
| `job-worker-lost` | `JobWorkerLostError` | `voltis/job` |
| `queue-closed` | `QueueClosedError` | `voltis/queue` |
| `queue-config-invalid` | `QueueConfigInvalidError` | `voltis/queue` |
| `queue-config-missing` | `QueueConfigMissingError` | `voltis/queue` |
| `queue-driver-not-workable` | `QueueDriverNotWorkableError` | `voltis/queue` |
| `queue-instance-file-unusable` | `QueueInstanceFileError` | not exported |
| `queue-invalid-job-row` | `InvalidJobRowError` | `voltis/queue` |
| `queue-lease-keeper-misuse` | `LeaseKeeperMisuseError` | not exported |
| `queue-lease-renewal-unconfirmed` | `LeaseRenewalUnconfirmedError` | not exported |
| `queue-lease-thread-boot-refused` | `LeaseThreadBootRefusedError` | not exported |
| `queue-lease-thread-start-failed` | `LeaseThreadStartError` | `voltis/queue` |
| `queue-option-invalid` | `QueueOptionInvalidError` | `voltis/queue` |
| `queue-push-in-manual-transaction` | `QueuePushInManualTransactionError` | `voltis/queue` |
| `queue-schedule-definition` | `ScheduleDefinitionError` | `voltis/queue` |
| `queue-store-unreachable` | `QueueStoreUnreachableError` | `voltis/queue` |
| `queue-sync-job-depth-exceeded` | `SyncJobDepthExceededError` | `voltis/queue` |
| `queue-table-mismatch` | `QueueTableMismatchError` | `voltis/queue` |
| `queue-tables-missing` | `QueueTablesMissingError` | `voltis/queue` |
| `queue-unknown-connection` | `UnknownQueueConnectionError` | `voltis/queue` |
| `queue-wiring` | `QueueWiringError` | `voltis/queue` |

---

## Related

- [Failures and retries](./failures-and-retries.md) — the exception chain these errors pass through, `JobOutcome`, and `failed()`.
- [Queueing](./queueing.md) — what a push checks, what a payload may hold, and queueing inside transactions.
- [Workers](./workers.md) — a worker's start, its lease thread, timeouts and entry files.
- [Events errors](../events/errors.md) — the errors the event system raises for queued listeners.
- [Database errors](../database/errors.md) — the transaction and unit-of-work errors a push can meet.
- [Mail errors](../mail/errors.md) — the errors a queued mail raises, beside the queue's own.
- [Production builds](../deployment/production-builds.md) — minification, and what it does to names.

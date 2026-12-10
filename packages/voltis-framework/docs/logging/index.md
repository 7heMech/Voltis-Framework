# Logging

Voltis ships a first-party Logger module with structured records, log levels, channels, async transports, formatters, processors, and a synchronous escape hatch for fatal errors and startup messages. It is designed for the common modern shapes: pretty terminal output in development, JSON to log aggregators in production, and a durable rotating file backup at all times.

---

## At a glance

- Configure logging in `config/logging.ts` at your app root (see [Development vs production](#development-vs-production)).
- Read logs anywhere at runtime via the global `log()` helper, or constructor-inject a `Logger`.
- Every log call produces a structured `LogRecord` that flows through processors, then transports. Before the first transport, the logger writes it once for all of them, every value readable and its secrets hidden.
- Secrets are hidden in every record: a field named `password`, `token` or `authorization`, at any depth, and a password or token written inside text, are written as `[hidden]` — see [Hiding secrets](./masking.md).
- `LogRecord.timestamp` is an [`Instant`](../datetime/type-model.md#instant--a-moment-on-the-global-utc-timeline) sourced from the framework's bound `Clock` — `Clock.freeze(...)` in a test makes log timestamps deterministic.
- Log calls are non-blocking — records are enqueued and drained on the next event-loop tick.
- A call's context is captured when the call is made: plain objects and arrays, and the objects the ORM hands out, show in the record as they were when logged — see [A record's context is captured at the call](#a-records-context-is-captured-at-the-call).
- Log any value: a date, a `bigint`, a `Map`, a class instance, an error with its own fields. Each one reaches the line readably, the same way in both formats, and nothing is dropped — see [How each value is written](./formatters.md#how-each-value-is-written).
- `fatal()` bypasses the queue and has every transport write the record immediately, so the message lands even if the process is about to exit, and a record no transport wrote is written to stderr. Pass `{ exit: true }` to terminate the process immediately after writing.
- Framework channels (`Application`, `Kernel`, `Console`, `HTTP`, `Router`, `Container`, `Server`, `Encryption`, `Hashing`, `Database`, `Queue`, `Events`, `Session`, `View`, `Mail`, `Auth`) are reserved and protected from userland config.

---

## A quick tour

```typescript
// Illustrative — assumes processPayment, a function of your own
import { log } from 'voltis/logging';

log().info('Server ready');
log().channel('Billing').warn('Invoice retry exceeded threshold', { invoiceId: 7 });

try
{
    await processPayment();
}
catch (error)
{
    log().channel('Billing').error('Payment processing failed', { error: error });
}
```

Console output (development):

```
2026-05-01T08:36:03.638Z [Voltis] [Server]       INFO   Server ready
2026-05-01T08:36:04.182Z [Voltis] [Billing]      WARN   Invoice retry exceeded threshold
  context={ invoiceId=7 }
2026-05-01T08:36:04.331Z [Voltis] [Billing]      ERROR  Payment processing failed
PaymentError: Card declined
    properties={ orderId=42 }
    at processPayment (modules/Billing/PaymentService.ts:42)
    at <anonymous> (modules/Billing/Controllers/PaymentController.ts:18)
```

File output (`storage/logs/app.log`, JSON one record per line):

```json
{"ts":"2026-05-01T08:36:04.331Z","level":"error","channel":"Billing","message":"Payment processing failed","context":{"error":{"name":"PaymentError","message":"Card declined","properties":{"orderId":42},"stack":["processPayment (modules/Billing/PaymentService.ts:42)","..."]}},"extra":{"env":"production"}}
```

---

## Log levels

| Level    | Numeric | Use for                                   |
|----------|---------|-------------------------------------------|
| `silent` | 0       | Sentinel — used as a minimum to suppress all output. |
| `debug`  | 1       | Verbose development info; route matches, container resolutions. |
| `info`   | 2       | General operational messages.             |
| `notice` | 3       | Normal but significant events.            |
| `warn`   | 4       | Something is off, but not broken.         |
| `error`  | 5       | A request or operation failed; recoverable. |
| `fatal`  | 6       | Unrecoverable; the process should die. Supports `{ exit: true }` to terminate after writing. |

The `level` field in `config/logging.ts` is the **minimum** level: any record below it is dropped without ever reaching a transport. Setting `level: 'info'` in production means every `log().debug(...)` call costs essentially nothing.

`fatal()` is special: it bypasses the async queue and asks every transport to write the record immediately, so the message is in every transport that can write at once before the process exits. See [`fatal()` and the exit option](#fatal-and-the-exit-option) for details.

---

## `fatal()` and the exit option

`fatal()` bypasses the async queue and asks every transport to write the record immediately, so the record lands even if the event loop is draining or the process is seconds from dying. When `fatal()` returns, each transport that can write at once has written it: the built-in `console`, `file` and `rotating-file` transports do. A transport that cannot, such as one that sends records over a network, is handed the record from the queue afterwards, which a process that exits first never does ([Transports — Writing a record immediately](./transports.md#writing-a-record-immediately)).

In addition to the standard `(message, context)` signature, `fatal()` accepts an optional `FatalOptions` third argument:

```typescript
// Illustrative — assumes error, the error being reported
import type { FatalOptions } from 'voltis/logging';
import { log } from 'voltis/logging';

// Write the record and continue running (default behaviour).
log().channel('Worker').fatal('Database connection lost', { error });

// Write the record, then call process.exit(1).
log().channel('Worker').fatal('Unrecoverable state — cannot continue', { error }, { exit: true });

// Write the record, then call process.exit(2).
log().fatal('Config schema invalid — cannot start', { error }, { exit: true, exitCode: 2 });
```

| Option     | Type      | Default | Description                                       |
|------------|-----------|---------|---------------------------------------------------|
| `exit`     | `boolean` | `false` | Terminate the process after the record is written. |
| `exitCode` | `number`  | `1`     | Exit code passed to `process.exit()`.             |

**Why `process.exit()` and not graceful shutdown?**  
`fatal()` is synchronous by design, and `Application.shutdown()` (which drains the async queue) is async. Calling `process.exit()` after the sync write is safe because the fatal record has already been persisted by every transport that writes at once. Any records still pending in the async queue were produced by work that did not complete — losing them is expected and acceptable in a truly unrecoverable scenario. That queue also holds the fatal record itself for a transport that could not write it immediately, such as one that reports to an error tracker, which is then never handed it. The record is not lost with the queue: when no transport wrote it immediately, `fatal()` writes it to stderr before it exits ([Transports — A fatal record no transport wrote immediately](./transports.md#a-fatal-record-no-transport-wrote-immediately)). If you want to drain the queue before exiting, leave `exit` out, call `await log().close()` manually and then `process.exit()`.

A failure no handler caught does not need either: the framework logs it at `fatal` and runs the graceful shutdown itself ([Uncaught failures](../system/uncaught-failures.md)).

---

## Channels

A channel is a label attached to every record produced through it. Channels are how you tell the logs apart in a busy stream.

```typescript
log().channel('Router').debug('Matched route users.index');
log().channel('HTTP').info('GET /users -> 200 (12ms)');
log().channel('Reports').warn('Query took 1.4s — consider an index');
```

Each call to `log().channel('X')` returns the *same* `ChannelLogger` instance for the same name — channels are cheap and the cache is built into the root Logger.

### Per-channel level overrides

Every channel listed in `config/logging.ts:channels` can carry its own `level` that takes precedence over the global minimum for records emitted on that channel:

```typescript
channels: [
    { name: 'app' },
    { name: 'Billing', level: 'debug' },   // verbose even when global level is 'info'
    { name: 'Analytics', level: 'warn' },  // quieter than the global level
],
```

The priority order the Logger applies at the gate is:

1. **Channel-specific override** — if the channel has a `level` entry, use it.
2. **Framework level** — if `framework.level` is set and the channel is a reserved framework channel, use that.
3. **Global minimum** — fall back to the top-level `level` field.

A channel-specific level of `'silent'` suppresses every record on that channel regardless of severity — useful for completely muting a noisy dependency channel during development.

> **Note:** Channels must still be declared in `config/logging.ts:channels` to receive a level override. Channels you write to without declaring them fall through to the global minimum.

### Reserved framework channels

These channel names are owned by the framework. You cannot declare them in your `config/logging.ts:channels` array — boot will fail with a `LoggerError` if you try.

| Channel       | Used by                                       |
|---------------|-----------------------------------------------|
| `Application` | Application boot/init/shutdown messages, a production boot with `app.debug` on (at `warn`), and a failure no handler caught: an uncaught exception (at `fatal`) and an unhandled rejection (at `error`, or at `fatal` when `app.unhandledRejections` is `'exit'`). |
| `Kernel`      | Module discovery, dependency map, route compilation. |
| `Console`     | CLI command invocation, console exception reports. |
| `HTTP`        | Request lifecycle, middleware errors, and, at debug level, each request refused by the CSRF check or the forwarded-request firewall, with what the request sent ([CSRF protection](../session/csrf.md#finding-why-requests-are-refused)). |
| `Router`      | Route resolution, redirect logic.             |
| `Container`   | DI resolution events (debug only), and a failure the framework contained where no caller could be told of it, such as a listener that threw while a request's scope was ending (at `error`). |
| `Server`      | HTTP server lifecycle.                        |
| `Encryption`  | Key-material warnings, encryption boot summary. |
| `Hashing`     | Argon2id calibration results.                 |
| `Database`    | Boot health check, slow queries, pool maintenance and shutdown. |
| `Queue`       | Queue workers starting and stopping, each job's start (debug) and finish, retries and failures, `failed()` hooks and job handlers that fail, scheduled runs, the queue supervisor and its workers, the `sync` driver's warnings, and jobs queued behind a COMMIT that could not be placed. |
| `Events`      | An event whose check for objects the ORM handed out stopped at its limit (debug only), a framework event whose delivery failed, and queued listeners a framework event was not delivered to. |
| `Session`     | A stored session or session value that could not be read back, a session started but never saved, a session lock that could not be released or that a request outlived, as the server starts the routes that keep a session and can change something with no CSRF check (at `warn`), and, at debug level, a request sent two session cookies, changes not saved because the session's ID was rotated meanwhile, a sign-out left to another request that replaced or locked the session, and a user agent that could not be read. |
| `View`        | A URL a view wrote that was blocked, and replaced, because its scheme is not one a page may link to, or could not be read; and a Vite development server's address file that was ignored, so pages load the built front end. |
| `Mail`        | Each mail the `log` mailer writes in place of sending it (at `info`), a mail the mail server refused for some of its recipients (at `warn`), a mail's outcome that could not be written to the mail history (at `error`; the mail itself is not affected), and, at boot in production, a default mailer that sends nothing or a mail server reached with no encryption (at `warn`). |
| `Auth`        | A sign-in that failed, with a password or with a magic link, the address and the link's token left out (debug only). A session ended because the sessions-invalidated stamp it held is not a stamp, and a session's record of signing in as another user that was removed because it could not be read or names another impersonator (each at `warn`). The start and the end of signing in as another user, with both users' ids, the reason given and why it ended (at `info`), and an `allowImpersonationWhen` rule that threw (at `error`). A user's sessions that could not be revoked after a password change or a deletion, an auth email that could not be sent, made or queued, and a streamed response that could not be checked or ended (each at `error`). A queued auth email that was no longer due (debug only). A recheck of open streams that failed, and an hourly prune that found a table missing (each at `warn`). As the server starts: no default mail sender, and, in production only, auth emails sent inside the request, an `app.url` that is not an `https` address in an app that signs users in, and a recheck of open streams that is turned off (each at `warn`). |

To quiet the framework as a group without giving up control of individual channels, set `framework.level` in your config:

```typescript
export const loggingConfig: LoggingConfigShape = {
    level: 'debug',
    framework: { level: 'warn' },   // framework channels stay quieter
    // ...
};
```

You can still _write_ to a framework channel from userland (`log().channel('Router').info(...)`) — that is just a label and is not a security boundary. You only cannot _reconfigure_ one.

---

## The configuration file

A complete annotated example, exactly what `create-voltis` ships with new projects:

```typescript
// config/logging.ts
import { env } from 'voltis/config';
import type { ApplicationEnvironment } from 'voltis/config';
import type { LogLevelInput, LoggingConfigShape } from 'voltis/logging';

const environment = env<ApplicationEnvironment>('APP_ENV', 'development');
const isDevelopment = environment === 'development';

export const loggingConfig: LoggingConfigShape = {
    level: env<LogLevelInput>('LOG_LEVEL', isDevelopment ? 'debug' : 'info'),

    default: 'app',

    channels: [
        { name: 'app' },
        // Add a level override to make a specific channel more or less verbose
        // than the global minimum. Omit level to inherit the global minimum.
        // { name: 'Billing', level: 'debug' },
    ],

    framework: {
        // level: 'warn',
    },

    transports: isDevelopment
        ? [
            { driver: 'console', format: 'pretty' },
            { driver: 'rotating-file', path: 'storage/logs/app.log',
              rotation: { strategy: 'daily', maxFiles: 7 }, format: 'json' },
        ]
        : [
            { driver: 'console', format: 'json' },
            { driver: 'rotating-file', path: 'storage/logs/app.log',
              rotation: { strategy: 'daily', maxFiles: 30 }, format: 'json' },
        ],

    processors: {
        introspection: false,
        memory: false,
        env: true,
        requestId: true,
        userId: true,
        timestamp: false,
    },

    queue: { maxSize: 10_000 },

    requests: { enabled: true, exclude: ['/health', '/ping', '/build/*'] },

    masking: {
        enabled: true,
        fields: {
            named: [
                'token', 'secret', 'authorization', 'proxy-authorization', 'cookie', 'set-cookie',
                'api_key', 'x-api-key', 'access_token', 'refresh_token', 'client_secret',
            ],
            containing: ['password'],
        },
        hideSecretsInText: true,
    },
};
```

The `masking` block decides which secrets are hidden in every record, and is explained on [Hiding secrets](./masking.md).

## Development vs production

Voltis does **not** infer logging shape from `NODE_ENV` or similar alone. You decide how each environment should behave in `config/logging.ts` by reading validated env values through `env()` from `voltis/config` (the same pattern `create-voltis` scaffolds for you).

### Typical pattern

1. **Pick an environment flag** — most apps use `APP_ENV` (typed as `ApplicationEnvironment` in the scaffold) and derive a boolean such as `isDevelopment` or `isProduction`.
2. **Set the global minimum level** — e.g. `debug` locally so verbose framework and app output is visible; `info` (or stricter) in production so `log().debug(...)` is dropped at the gate with almost no cost. Override per deploy with `LOG_LEVEL` if your `env.schema.ts` exposes it.
3. **Split transports and formatters** — pretty console + JSON file in development (human-readable terminal, structured disk backup); JSON on both console and file in production so `stdout` and files are both safe for aggregators (Datadog, Loki, Elasticsearch, and so on). Adjust `rotation.maxFiles` on each `rotating-file` transport when retention should differ by environment (`0` means keep every archive — pruning is disabled; see [Rotating file](./transports.md#rotating-file)).
4. **Tune processors** — expensive options such as `introspection` and `memory` are usually left `false` everywhere except short-lived debugging sessions; you can still branch them with `isDevelopment` if you prefer. `userId` puts the signed-in user's id on each record of their requests, which ties those records to a person ([Processors](./processors.md#useridprocessor)).
5. **Framework noise** — optional `framework.level` (e.g. `warn` in production) quiets reserved channels (`HTTP`, `Router`, …) as a group while your own channels stay verbose.
6. **Request logging** — `requests.enabled`, `exclude`, and optional `includeIp` can all be driven from the same `environment` variable. See [request logging](./request-logging.md).

### Example: staging or multiple non-production environments

When you have more than `development` and `production`, branch on `environment` explicitly instead of a single `isDevelopment` flag:

```typescript
const environment = env<ApplicationEnvironment>('APP_ENV', 'development');
const isProduction = environment === 'production';
const isDevelopment = environment === 'development';

export const loggingConfig: LoggingConfigShape = {
    level: env<LogLevelInput>('LOG_LEVEL', isDevelopment ? 'debug' : 'info'),
    // ...
    transports: isProduction
        ? [
            { driver: 'console', format: 'json' },
            { driver: 'rotating-file', path: 'storage/logs/app.log',
              rotation: { strategy: 'daily', maxFiles: 30 }, format: 'json' },
        ]
        : [
            { driver: 'console', format: 'pretty' },
            { driver: 'rotating-file', path: 'storage/logs/app.log',
              rotation: { strategy: 'daily', maxFiles: 14 }, format: 'json' },
        ],
};
```

Staging then gets the same 'verbose console / longer retention' shape as development unless you add another branch for `environment === 'staging'`.

### Checklist

| Concern | Where to configure |
|---------|-------------------|
| Minimum level for all channels | `level` + optional `LOG_LEVEL` env |
| Per-channel level override | `channels[].level` |
| Quieter framework-only output | `framework.level` |
| Console vs file, pretty vs JSON | `transports[]` (often a ternary on `environment`) |
| Archive retention | `rotation.maxFiles` (`0` = keep all archives, no pruning) |
| Expensive metadata (stack, memory) | `processors.introspection`, `processors.memory` |
| User ids on records, and how long logs that hold them are kept, by your privacy policy | `processors.userId`, `rotation.maxFiles` |
| HTTP access lines and path skips | `requests` — [request-logging.md](./request-logging.md) |
| Queue back-pressure | `queue.maxSize` |
| Secrets hidden in every record | `masking` — [Hiding secrets](./masking.md) |

Because `config/logging.ts` is plain TypeScript evaluated at boot, you can use any conditional logic to compute the shape — environment-conditional transports, runtime feature flags, and so on. There is no DSL, no schema-only declaration; the file _is_ the configuration.

See [transports.md](./transports.md), [formatters.md](./formatters.md), [processors.md](./processors.md), and [request-logging.md](./request-logging.md) for the deep dives. A request `exclude` entry is a whole path, matched exactly, or a folder followed by `/*`, which matches every path under it; see [Path exclusions](./request-logging.md#path-exclusions) in the request-logging guide.

---

## How records flow

```
log().channel('Foo').info('msg', { key: 'value' })
    │
    ▼
Logger.dispatchFromChannel(...)
    │  - level gate: channel override → framework level → global minimum
    │  - build LogRecord, capturing its context
    │  - run every Processor in order (mutates record.extra)
    │
    ▼
LogQueue.enqueue(record)             ← returns synchronously
    │
    ▼ (next event-loop tick via setImmediate)
LogQueue.drain()
    │
    ▼
LogRecordWriter.write(record)        ← once, for every transport
    │  - write each value in its readable form
    │  - hide its secrets (the masking block)
    │
    ▼ for each transport:
        - skip if record.level < transport.minimumLevel
        - await transport.handle(writtenRecord)
        - stop iteration if transport.bubble === false
```

`fatal()` skips the queue: it writes the record the same way, then walks the transport list synchronously through `transport.writeImmediately(writtenRecord)`. The record is queued only for the transports that answered `NotWritten`, which receive it through `handle()`. When no transport answered `Written`, the logger writes the record to stderr. If `{ exit: true }` is passed, `process.exit()` is then called, before the queue can hand the record to those transports.

---

## A record's context is captured at the call

A log call's context is captured when the call is made, not when the logger writes the record on a later tick, so a value it copies shows in the record as it was when the line was logged. Only a record that passes the level gate is captured.

- **Plain objects and arrays are copied, at every depth.** A field reassigned or an item pushed after the call does not show in the record. A value the context holds twice, or a cycle, is copied once. An own `__proto__` key, such as `JSON.parse` makes from untrusted input, is not kept as a key, so it does not reach the line.
- **Any other value travels by reference:** an `Error`; a datetime primitive; a `Date`, a `Map` or a `Set`; an instance of a class of your own. Change one before the queue drains, and the record shows the change. Each is written in its readable form when the logger writes the record: a date as its ISO text, a `Map` as its entries, a class instance as its fields with its class name, as [How each value is written](./formatters.md#how-each-value-is-written) lists.
- **An `Error` is kept as it is, unless it holds an object the ORM hands out** through its own fields, its `cause` or an `AggregateError`'s errors, all of which a log writes. Such an error is captured as a copy of itself: the same class, name, message and stack, with that object copied while its request runs, as below.
- **An object the ORM hands out is copied while its request runs.** A row or an entity, a document or an array read off one, and a class instance that holds one through its own enumerable properties — a page of rows, a `Result` holding a row — are captured as plain copies of their own enumerable properties, and a `Map` or a `Set` an entity holds as a copy of its entries. Formatting the record later reads nothing from them, so the line shows the object's properties as they were when logged, after its request has ended too. A `Date` an entity holds is kept by reference, like any `Date`, so an edit made to it in place before the queue drains shows in the record, where a new `Date` the entity is given does not. A row's, an entity's or a class instance's copy is a plain object: it keeps the properties, not the class.
- **A row, an entity, or a document, an array, a `Map` or a `Set` read off one, logged where it may not be read** — from another request, from code no request runs, or after its request has ended — is recorded as the placeholder `console.log` prints for it, and the call does not throw. A class instance holding one is copied with the placeholder in that object's place:

```
[a row of table 'posts', which belongs to another request]
```

A document, an array, a `Map` or a `Set` read off a row or an entity is recorded the same way, as `[an object, whose request has ended]`, `[an object, which belongs to another request]` or `[an object, which belongs to a request this code runs outside]`, on its own or inside a plain object or a class instance, and the call does not throw. To record its values from there, log a copy made while the request runs: `copyOf(...)`, from `voltis/database`, copies a document, an array, a `Map` or a `Set` read off a row or an entity.

Why an ORM object belongs to its request, and what reads it where, is on [Where state lives](../database/orm/where-state-lives.md).

---

## Reading logs at runtime

Two equivalent ways to get the Logger:

```typescript
// Global helper — works anywhere after Application is constructed
import { log } from 'voltis/logging';
log().channel('Billing').info('...');

// Constructor injection — preferred inside DI-managed classes
import { Logger } from 'voltis/logging';

export class BillingService
{
    public constructor(private readonly logger: Logger) {}

    public charge(invoiceId: number): void
    {
        this.logger.channel('Billing').info('Charging invoice', { invoiceId });
    }
}
```

The framework registers the same singleton Logger on the service container under the type name `'Logger'`, so any class with a constructor parameter typed `Logger` gets the global instance auto-injected.

### Waiting for lines to be written: `flush()`

A log call queues its record and returns at once; the queue is drained on a later turn of the event loop. `await log().flush()` waits until every record logged so far has been handed to every transport, and each transport's own `flush()` has returned:

```typescript
// Illustrative — a long loop of CPU work with no await of its own
for (const [index, row] of rows.entries())
{
    summarise(row);

    if (index % 1_000 === 0)
    {
        log().channel('Reports').info('Summarised rows.', { done: index });
        await log().flush();
    }
}
```

Code that never awaits gives the queue no turn to drain, so the lines it logs wait until it does. That matters most in a queue job that blocks past its timeout: the worker's process is then ended, and the lines the job logged since its last `await` are lost. Calling `await log().flush()` every so many iterations, rather than after every line, since each call waits on the transports, keeps them; being an `await`, it also lets the job's timeout and abort signal act ([Workers](../queue/workers.md)). The logger flushes itself at shutdown, so a request or a command needs no `flush()` before it ends.

---

## Graceful shutdown

The logger's drain — flushing the async queue, awaiting each transport's `flush()`, then closing each transport — runs as the **final step** of the framework's [shutdown sequence](../system/shutdown.md#the-shutdown-sequence). Closing last is deliberate: every earlier step (the HTTP drain, your `shutdown()` hooks, container disposal) can still `log()`, and the queue flush guarantees their final entries are persisted before file writers are torn down.

A misbehaving sink cannot stall the process indefinitely: the whole sequence — the logger close included — races the shutdown watchdog (`app.shutdown.timeoutMs`, default 30s). If a transport's `close()` hangs, the watchdog names the `logger-close` step, flushes what it can within a short grace, and the process exits with code 1 rather than hanging until the orchestrator's `SIGKILL`.

The full sequence — signal handling, drain behaviour, hooks, and failure semantics — lives in [Graceful Shutdown](../system/shutdown.md). You should not wire your own `SIGTERM`/`SIGINT` handlers, or `uncaughtException`/`unhandledRejection` listeners, in `main.ts` — the framework registers them automatically ([Uncaught failures](../system/uncaught-failures.md)).

---

## Related

- [`fatal()` and the exit option](#fatal-and-the-exit-option) — sync write + optional process termination
- [Transports](./transports.md) — console, file, rotating-file, null, plus writing your own
- [Uncaught failures](../system/uncaught-failures.md) — the `fatal` and `error` records the framework writes for a failure no handler caught, and the stderr line when no transport wrote one
- [Formatters](./formatters.md) — pretty vs JSON, custom formatters
- [Hiding secrets](./masking.md) — the `masking` block: the field names and the secrets inside text hidden in every record
- [Processors](./processors.md) — env, memory, request-id, user-id, introspection, timestamp
- [Request logging](./request-logging.md) — `RequestLoggingMiddleware`, the record it writes for each request, and leaving paths out of it
- [Where state lives](../database/orm/where-state-lives.md) — why an object the ORM hands out belongs to its request, and what a log line can read of it
- [Workers](../queue/workers.md) — the `Queue` channel's lines from a worker, the job id each job's lines carry, and `flush()` in long CPU work
- [Mail — Configuration](../mail/configuration.md) — the `log` mailer and the production warnings behind the `Mail` channel's lines

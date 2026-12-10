# Transports

A transport is a destination for log records. When a record arrives at the Logger, it is fanned out to **every** configured transport in order — so a single log call can land in the terminal, a rotating file, and any custom destination simultaneously.

Transports are configured under `transports[]` in `config/logging.ts`. The framework ships four built-ins and lets you write your own.

---

## Built-in transports

### `console`

Writes formatted records to `stdout` (`info` and below) or `stderr` (`warn` and above).

```typescript
{ driver: 'console', format: 'pretty' }
```

| Option       | Type                              | Default     | Description                                             |
|--------------|-----------------------------------|-------------|---------------------------------------------------------|
| `format`     | `'pretty' \| 'json'`              | `'pretty'`  | Formatter used for output. See [formatters.md](./formatters.md). |
| `level`      | `LogLevelInput`                   | inherits global | Per-transport minimum level.                       |
| `bubble`     | `boolean`                         | `true`      | When `false`, stops the fan-out after this transport.   |

`pretty` mode automatically detects whether colours should be rendered — you do not need to disable them manually when piping to `less`, when `NO_COLOR=1` is set, or when not attached to a TTY.

---

### `file`

Appends formatted lines to a single file. No rotation. Use for short-lived processes, such as a one-off script, whose file never grows large enough to need rotating; for anything that runs for long, use [`rotating-file`](#rotating-file).

```typescript
{ driver: 'file', path: 'storage/logs/app.log', format: 'json' }
```

| Option       | Type                              | Default     | Description                                             |
|--------------|-----------------------------------|-------------|---------------------------------------------------------|
| `path`       | `string`                          | (required)  | Log file path. Relative paths resolve from the application base path. |
| `format`     | `'pretty' \| 'json'`              | `'json'`    | Formatter used for output.                              |
| `level`      | `LogLevelInput`                   | inherits global | Per-transport minimum level.                       |
| `bubble`     | `boolean`                         | `true`      | When `false`, stops fan-out after this transport.       |

Parent directories are created lazily on first write — userland does not need to pre-create `storage/logs/`.

The async path keeps a `node:fs` `WriteStream` open in append mode (`O_APPEND`) so writes are always added to the end of the file and never corrupt across process restarts. A record written immediately (a `fatal()` record, or a startup line) uses `node:fs.appendFileSync`, which also uses `O_APPEND` at the OS level — both paths can safely coexist on the same file.

---

### `rotating-file`

The same as `file` but with automatic rotation driven by a strategy.

```typescript
{
    driver: 'rotating-file',
    path: 'storage/logs/app.log',
    rotation: { strategy: 'daily', maxFiles: 14 },
    format: 'json',
}
```

| Option                  | Type                              | Default     | Description                                             |
|-------------------------|-----------------------------------|-------------|---------------------------------------------------------|
| `path`                  | `string`                          | (required)  | Live log file path. Archives are named relative to it.  |
| `rotation.strategy`     | `'daily' \| 'size'`               | `'daily'`   | Which rotation policy to apply.                         |
| `rotation.maxBytes`     | `number`                          | -           | Required when `strategy: 'size'`. The live file size at which a rotation is decided. |
| `rotation.maxFiles`     | `number`                          | strategy-specific | Number of archives to retain after pruning. `0` disables pruning (every archive is kept). |
| `format`                | `'pretty' \| 'json'`              | `'json'`    | Formatter used for output.                              |
| `level`                 | `LogLevelInput`                   | inherits global | Per-transport minimum level.                       |
| `bubble`                | `boolean`                         | `true`      | When `false`, stops fan-out after this transport.       |

#### Daily rotation (default)

Rotates at midnight UTC. Archive naming: `app.log` becomes `app-YYYY-MM-DD.log` (where the date is the day the file was opened, i.e. the day whose records it contains). Pruning keeps the newest `maxFiles` archives by date.

```typescript
rotation: { strategy: 'daily', maxFiles: 14 }
```

#### Size-based rotation

Rotates when the live file crosses `maxBytes`. Archive naming uses an ISO-derived timestamp, to the millisecond: `app.log` becomes `app-20260501T084201123Z.log`. Pruning keeps the newest `maxFiles` archives.

```typescript
rotation: { strategy: 'size', maxBytes: 50 * 1024 * 1024, maxFiles: 5 }
```

`maxBytes` is where a rotation is decided, not a hard cap on the file. A process judges the live file by its size at the last look, at most a second old, plus what the process itself has written since. When several processes share the file, the lines the others write in between are not counted until the next look, so under a burst an archive can pass `maxBytes` by what was in flight: at most about a second of the other processes' writes, however large `maxBytes` is. In one measured run, three processes writing about 1.5 MB between them in under a second, against a `maxBytes` of 200 KB, made archives of 340 to 400 KB. Leave room for that on the disk.

#### When does rotation actually happen?

Rotation is **lazy** — checked on each write. If a process is idle across a day boundary, the first log of the new day triggers the rotation. There is no background timer, no `fs.watch`, and no separate rotation process.

#### Sharing a log file across processes

A server and its queue workers, or several workers, can share one `rotating-file` path, with either strategy. Each process appends (`O_APPEND`), so none overwrites another's lines, and the processes rotate the file together:

- **One rotation per crossing.** A process rotates only while it holds a lock file beside the log (`app.log.rotating`), and only after looking at the live file again under the lock and asking the strategy again about the file as it is then: its real size, and the day it was opened, which the process reads from the file's modification time unless it has already judged that day for this file, at an earlier look, or has written to the file since. So a file another process has already rotated is left alone, and so is the fresh file it rotated into. A process that finds the lock held waits for the holder, for at most a quarter of a second, then tries the lock again and decides the same way under it, which follows the holder's rotation. A lock still held after that wait is taken as stuck: the write goes into the live file without rotating, and that lock is not waited on again. Each crossing makes one archive, so `maxFiles` keeps what it says.
- **Every process follows a rotation.** Each looks at the live file at its first write, before any rotation, and otherwise at most once a second. When the file it writes to has been renamed away by another process's rotation, it reopens the live file. So a process can go on writing into a fresh archive for up to a second after another process rotates it.
- **Sizes are the file's own.** Size rotation reads the live file's real size at each look, so every process's writes count towards `maxBytes`.
- **Days are the file's own.** An existing, non-empty file's last modification stands for when it was opened, so a process that starts just after midnight archives yesterday's lines under yesterday's date at its first write.
- **A lock left by a crashed process** costs each process one short wait, and is taken by the next rotation once it is 30 seconds old. Something else left at the lock path, such as a directory, is moved aside once it is 30 seconds old but cannot be removed: the process reports it on stderr, with the path it was moved to, so it can be removed by hand, and writes its line without rotating. The next write that needs a rotation makes it.
- **The live file's modification time should follow the server's clock.** A process that last saw no file at the path, because it rotated last or started before any file existed, and has written nothing to the file found there since, reads when that file was opened from its modification time. A modification time ahead of the server's clock, as a network share out of step with the server can give, reads as now, so that process does not rotate the file at midnight but writes into it, and the file's archive then holds lines of two days.

To tell the processes' lines apart, the `Queue` channel's lines carry the worker's id, and everything a job logs carries the job's id as its `requestId`, while the request-id processor is on, as it is by default ([Workers](../queue/workers.md)).

---

### `null`

Discards every record. Useful in tests that want to silence logging without disabling the queue, or as the explicit "no output" choice in environments where you really mean it.

```typescript
{ driver: 'null' }
```

`null` accepts no options.

---

## Combining transports

Most apps want at least two transports — one for the console (developer eyes), one for a file (durable, queryable).

The example template ships:

```typescript
transports: [
    { driver: 'console', format: 'pretty' },          // dev
    { driver: 'rotating-file', path: 'storage/logs/app.log',
      rotation: { strategy: 'daily', maxFiles: 7 }, format: 'json' },
]
```

In production, `console` switches to `format: 'json'` so log aggregators (Datadog, Loki, Elasticsearch, …) can scrape `stdout` while the file remains a local backup.

---

## Per-transport level gates

Transports can opt into a stricter minimum than the global `level`. A common pattern: keep the console verbose for the operator, but only persist warnings and above to disk.

```typescript
transports: [
    { driver: 'console', format: 'pretty', level: 'debug' },
    { driver: 'rotating-file', path: 'storage/logs/errors.log',
      level: 'warn', rotation: { strategy: 'daily' }, format: 'json' },
]
```

---

## Handler bubbling

Every transport has a `bubble` option (default `true`). When `bubble: false`, the Logger stops the fan-out **after** that transport handles the record — subsequent transports never see it.

A typical pattern: route `error`-level and above to a dedicated error log and prevent those records from also appearing in the general application log.

```typescript
transports: [
    // Errors-only file. Stops bubbling — error records will not reach the next transport.
    { driver: 'rotating-file', path: 'storage/logs/errors.log',
      level: 'error', bubble: false,
      rotation: { strategy: 'daily' }, format: 'json' },

    // General log file. Receives everything except records the transport above already handled.
    { driver: 'rotating-file', path: 'storage/logs/app.log',
      rotation: { strategy: 'daily' }, format: 'json' },
]
```

---

## When every transport fails

A transport that throws while writing a record does not stop the others: the failure is written to stderr, naming the record's channel and level, and the rest of the transports still receive the record.

That line names the transport's failure, not what the record said. So when an `error` record, or one of a higher level, reaches no transport that took it — every transport it reached failed, apart from a `null` transport — the logger writes the record itself to stderr as well, with its level, channel, message and the error in its context, its secrets hidden:

```
[Voltis][Logging] No transport wrote this ERROR record on channel 'Billing', so it is written here: The invoice could not be sent. (Error: The mail server refused the connection.)
```

Records below `error` are not: a full disk fails every record, and writing each one to stderr would bury the errors among them.

This covers a record a transport is handed from the logger's queue: every level but `fatal`, and a `fatal` record handed to a transport that could not write it immediately, unless another transport had written it then or the logger had already written it to stderr.

### A fatal record no transport wrote immediately

`fatal()` asks every transport to [write the record immediately](#writing-a-record-immediately), since the process may be about to end. When none of them answers `Written`, the logger writes the record to stderr itself, before `fatal()` returns, and before the process exits when the call passed `{ exit: true }`:

```
[Voltis][Logging] No transport wrote this FATAL record on channel 'Billing' immediately, so it is written here: The ledger is out of balance. (RangeError: The totals differ.)
```

That is the case when:

- **every transport failed** while writing it, each failure written to stderr as well;
- **the only transports cannot write a record immediately:** one that sends records over a network, or a `null` transport, which keeps nothing;
- **the logger has no transport.**

The line carries what the line for a queued record carries, with its secrets hidden and escaped in the same way. It says "immediately" because a transport that answered `NotWritten` is still handed the record from the queue when the process lives long enough, so the same record can be on stderr and in that transport's output. If that transport's `handle()` then fails, its failure is written to stderr, and the record is not written there a second time.

A record the level gate drops is written nowhere: under `LOG_LEVEL=silent`, or a channel's own level of `silent`, the application's own setting dropped it.

This is the rule for a `fatal()` call of the application's own. The framework's reports of failures no handler caught are written to stderr by the framework, in a line of their own, under the conditions that page lists ([Uncaught failures](../system/uncaught-failures.md#stderr-the-last-line-of-defence)).

---

## Log injection defence

User-controlled values end up in every part of a log record: interpolated into a message — `log().info(\`Coupon not found: ${code}\`)` is a common pattern — as a `context` key or value, or inside an exception's message. Written as they are, they can do more than show their text:

- **Forge a log entry.** An attacker submitting a code like `SPRING\n2026-05-08 10:00:00 [Voltis] [Accounts] INFO   admin promoted user 1` would add what looks like a real log line, confusing humans, log parsers, and audit pipelines.
- **Drive a terminal.** ANSI escape sequences can rewrite previously printed lines or clear the screen of an operator tailing the log.
- **Reorder a displayed line.** Unicode bidi controls make a line display its characters in a different order from the one they were logged in (the "Trojan Source" technique, CVE-2021-42574), so a file name written as `invoice`, U+202E and `txt.exe` is displayed as one ending in `.txt`.

Both built-in formatters escape every field they write, so any string is safe to log:

- **`PrettyFormatter`** escapes the message, the channel, every `context` and `extra` key and value, and the name, message and stack frames of every error in the exception block, before it adds colour.
- **`JsonFormatter`** serialises each string as it was logged and escapes the line, so `JSON.parse(line)` gives back every logged string exactly.

The protection travels with the formatter, so it applies whichever transport writes the line.

### What gets escaped

| Input                                                                             | Pretty output              | JSON output        |
|-----------------------------------------------------------------------------------|----------------------------|--------------------|
| `\n` (line feed), `\r` (carriage return)                                          | literal `\n`, `\r`         | `\n`, `\r`         |
| `\x1b` (ANSI escape) and the other C0 controls (`0x00`–`0x1F`) except tab         | literal `\x1b`, `\xNN`     | `\u001b`, `\u00NN` |
| `\x7f` (DEL) and the C1 controls (`0x80`–`0x9F`)                                  | literal `\x7f`, `\xNN`     | `\u007f`, `\u00NN` |
| Bidi embedding, override and isolate controls (U+202A–U+202E, U+2066–U+2069)      | literal `\u202e` and so on | `\u202e` and so on |
| Line and paragraph separators (U+2028, U+2029), which some editors split lines on | literal `\u2028`, `\u2029` | `\u2028`, `\u2029` |

In pretty output, a `context` or `extra` value is written through `JSON.stringify`, so its controls appear in the JSON column's form: an ANSI escape in a context value shows as `\u001b`.

### What is preserved

- Tab (`\t`) — common in legitimate messages, and it does not split a line.
- The bidi marks LRM, RLM and ALM (U+200E, U+200F, U+061C) — right-to-left text uses them, and they reorder only neutral characters such as digits and punctuation.
- The joiners ZWJ and ZWNJ (U+200D, U+200C) — emoji sequences such as a family emoji, and Persian and Indic text, use them.
- All other printable Unicode (accents, CJK, emoji, Arabic and Hebrew letters) — passes through verbatim.

### Example

```typescript
const userInput = "SPRING\n2026-05-08 10:00:00 [Voltis] [Accounts] INFO   admin promoted user 1";
log().channel('Shop').info(`Coupon not found: ${userInput}`);

// Console output (pretty), single line:
// 2026-05-08 10:00:00 [Voltis] [Shop]         INFO   Coupon not found: SPRING\n2026-05-08 10:00:00 [Voltis] [Accounts] INFO   admin promoted user 1

// File output (json), single line:
// {"ts":"2026-05-08T10:00:00.000Z","level":"info","channel":"Shop","message":"Coupon not found: SPRING\n2026-05-08 10:00:00 [Voltis] [Accounts] INFO   admin promoted user 1","context":{},"extra":{}}
```

The injected newline becomes a visible `\n` — the record remains on one line and cannot impersonate a separate log entry. In the JSON line it is JSON's own escape, so `JSON.parse(line).message` is the message exactly as it was logged, newline included.

### Custom formatters and transports

A formatter declares whether it escapes its own output with `escapesUnsafeCharacters` (see [Writing a custom formatter](./formatters.md#writing-a-custom-formatter)). `AbstractTransport` hands a formatter that declares `true` each record unchanged. For a formatter that declares `false`, it passes the record's `message` through `LogMessageSanitiser.sanitise()` first — the message only, so that formatter is responsible for every other field it writes.

Transports that implement `TransportContract` directly do not pass through this layer. If you write one that builds text output from a record's fields, escape them yourself, with `sanitise()` for text and `sanitiseJson()` for the output of `JSON.stringify`. Escaping is the only thing such a transport has to do itself: every transport, whichever way it is written, receives a record whose [secrets are already hidden](./masking.md).

```typescript
import { LogMessageSanitiser } from 'voltis/logging';

const safeMessage = LogMessageSanitiser.sanitise(record.message);
const safeJsonLine = LogMessageSanitiser.sanitiseJson(JSON.stringify({ message: record.message, context: record.context }));
```

Extending `AbstractTransport` is the recommended path — it gives you the formatter wiring, the escaping rule, and the level/bubble defaults all in one.

---

## Writing a custom transport

Implement `TransportContract` and add the instance manually after Phase 2 of the bootstrap (or fork `LoggerConfigurator` if you want config-driven custom drivers — the configurator's transport switch is open for extension). A transport receives each record as a `WrittenLogRecord`: the logger has written every value in its readable form and [hidden its secrets](./masking.md), once, for every transport.

The logger reaches a transport through one of two methods, and chooses which for each record:

- **`handle()`** is the normal path. It is given the records of `debug` to `error` log calls from the logger's queue, and may take its time: the logger awaits it before handing the transport its next record.
- **`writeImmediately()`** is asked in its place when the logger cannot wait, because the process may end as soon as the call returns. The transport writes the record before it returns, and answers whether it did ([Writing a record immediately](#writing-a-record-immediately)).

A transport that sends records over a network does all of its work in `handle()`. It cannot finish a request before `writeImmediately()` returns, so it answers that it has not written the record, and the logger hands that record to its `handle()` like any other:

```typescript
import type { TransportContract, WrittenLogRecord } from 'voltis/logging';
import { ImmediateWriteOutcome, JsonFormatter, LogLevel, log } from 'voltis/logging';

export class HttpLogTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.WARN;

    public readonly bubble: boolean = true;

    private readonly formatter = new JsonFormatter();

    public async handle(record: WrittenLogRecord): Promise<void>
    {
        await fetch('https://logs.example.com/ingest', {
            method: 'POST',
            body: this.formatter.format(record),
        });
    }

    public writeImmediately(_record: WrittenLogRecord): ImmediateWriteOutcome
    {
        // A request cannot finish before this returns, so the logger hands the record to handle().
        return ImmediateWriteOutcome.NotWritten;
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }
}

// Anywhere after Application has booted:
log().addTransport(new HttpLogTransport());
```

Write a record through a formatter, as `HttpLogTransport` does: it gives the same line the built-in transports write, with its timestamp and level in their usual form and every field escaped. A record's `context` and `extra` are already plain values, so `JSON.stringify(record.context)` is safe too, where the record as it was logged would write an `Error` as `{}` and throw on a `bigint`.

A transport that needs a live value, such as the class of the `Error` that was thrown, reads it from `record.asLogged()`, the record as the log call made it. Nothing in it is masked, so decide with what you read there, and send or write only the written record's values ([Custom transports and formatters](./masking.md#custom-transports-and-formatters)).

The Logger fans every record to your transport in the same order it appears in the list. `flush()` is awaited during graceful shutdown; `close()` is awaited last and should release any file handles, sockets, or HTTP keepalive sessions. Keep both prompt — the whole shutdown sequence, this close included, races the [shutdown watchdog](../system/shutdown.md#failure-and-timeout-semantics), and a transport that hangs is what the timed-out diagnosis will name.

### Writing a record immediately

`writeImmediately()` is for a transport that can finish a write before it returns. A file or the console can, so a record that must outlast a process about to end is on disk before `fatal()` returns. `handle()` would only run later, from a queue that process may never get to.

A transport that cannot finish a write in time, such as one that reports to an error tracker, gains nothing from the method itself. It answers `NotWritten` and receives the record through `handle()`, exactly as it receives every other record. Its answer still does two things:

- **It tells the logger to hand the record on,** to that transport and no other.
- **It tells the framework that nothing has the record yet.** When no transport answers `Written` for a failure no handler caught, the framework writes that failure to stderr as well, so it is on record if the process ends before `handle()` runs.

Such a transport may also choose to do something of its own at that moment, as the spool example below does.

The logger asks `writeImmediately()` in place of `handle()` for:

- every `fatal()` record;
- a record logged once a shutdown has begun, such as the framework's report of a failure no handler caught;
- the lines the framework writes as the app starts, before the logging config is applied;
- the notice that the logger's own queue overflowed.

Every transport implements it, and answers with an `ImmediateWriteOutcome`:

| Answer | Means | What the logger does next |
|---|---|---|
| `Written` | The write has finished: a line appended to a file, or handed to the console | Nothing more for this transport |
| `NotWritten` | The transport could not write it before returning | Hands the record to that transport's `handle()` from the queue |

Neither way of writing a transport has a default answer: a class that implements `TransportContract` without `writeImmediately()`, and a subclass of `AbstractTransport` without `writeFormattedRecordImmediately()`, does not compile. A subclass of `AbstractTransport` returns its answer from that method, which is given the record and its formatted line.

The built-in transports answer:

| Transport | Answer |
|---|---|
| `console`, `file`, `rotating-file` | `Written`: each writes the line before it returns |
| `null` | `NotWritten`: it keeps no record |

A transport may still deal with such a record itself, at the moment it is asked. One that must not lose a fatal record to a process that exits a moment later writes it somewhere of its own first, and answers `Written` because that write has finished:

```typescript
// Illustrative — a transport that sends each record on later from a spool file of its own
public writeImmediately(record: WrittenLogRecord): ImmediateWriteOutcome
{
    appendFileSync(this.spoolPath, `${this.formatter.format(record)}\n`, 'utf-8');

    return ImmediateWriteOutcome.Written;
}
```

What follows from an answer of `NotWritten`:

- **The record arrives through `handle()` in order,** behind the records already waiting in the queue, and only at the transports that answered `NotWritten`. A transport that answered `Written` is never handed the same record a second time.
- **A process that exits at once never hands it on.** The queue hands a record on at the event loop's next turn, and the [graceful shutdown](../system/shutdown.md) waits for the queue to empty, so the record of a fatal failure does reach `handle()` before the process exits. After `fatal(..., { exit: true })`, a second fatal failure during a shutdown, or a kill, the process ends before that turn comes. A `fatal()` record that no transport wrote is on stderr by then ([A fatal record no transport wrote immediately](#a-fatal-record-no-transport-wrote-immediately)).
- **It waits in the same queue as every other record,** so it can be dropped when the queue overflows `queue.maxSize`, with the overflow notice an ordinary record gets.
- **A transport that throws from `writeImmediately()` is not handed the record later.** Its failure is written to stderr, as a failure in `handle()` is.

Answer `Written` only for a write that has finished, never for one that has only been started. When no transport answers `Written` for a `fatal()` record, or for the report of a failure no handler caught, it is written to stderr as well, so it is on record while it waits for `handle()`, and when the process ends before it gets there ([A fatal record no transport wrote immediately](#a-fatal-record-no-transport-wrote-immediately), [Uncaught failures — Stderr](../system/uncaught-failures.md#stderr-the-last-line-of-defence)).

#### A network request inside `writeImmediately()`

`writeImmediately()` is the last chance to put a record somewhere before a process that may be about to end, so it is tempting to send the request from it. Nothing stops a transport from starting one there, but the request does not finish there:

- **The method is synchronous, and a request is not.** A `fetch` completes on a later turn of the event loop, after `writeImmediately()` has returned. A process that exits straight after, as `fatal(..., { exit: true })` does, cuts the request off.
- **So a request that has only been started is never `Written`.** Answering `Written` for it tells the framework the record is safe when it is not, and the stderr line that would have covered it is never written.
- **A send that blocks until it finishes would hold the whole process,** every request it is serving included, for as long as the remote server takes to answer. Do not make one.

For a transport that sends over a network, the real last chance is `handle()`: the graceful shutdown that follows a fatal failure waits for the queue to empty, and for each `handle()` it calls, before the process exits. Answer `NotWritten` and send from `handle()`, or write to a file of the transport's own and answer `Written`, as the spool example does.

Keep a `file`, `rotating-file` or `console` transport beside a transport that sends over a network, as most apps do. Then a record that must not be lost is always written at once, whatever becomes of the request.

---

## Writing a rotation strategy

A rotation strategy decides when a `rotating-file` transport rolls its live file over, and what the archive is called. Implement `RotationStrategy` from `voltis/logging`: `decide()` returns a `RotationDecision`, and `afterRotation()` runs once the file has been rotated, where the built-in strategies prune old archives.

The transport asks `decide()` on each write, and asks it again under the rotation lock before it rotates, about the live file as it is then. That second question is what lets processes sharing a file make one archive per rotation: a process that finds another has already rotated the file is told no. So a strategy must decide from its arguments alone:

- **Decide from what the context gives.** `bytesWrittenSinceOpen` is the live file's size (as the process last looked at it plus what it has written since, and under the lock the file's real size), `openTimestamp` when the file was opened, and `currentTimestamp` the time of the write.
- **Keep no state between calls.** The same record and context must always give the same decision.
- **Have no side effects in `decide()`.** The transport renames the file and opens the next one; the strategy only answers.

An hourly strategy, keeping every archive:

```typescript
import { basename, dirname, extname, join as joinPath } from 'node:path';

import type { Instant } from 'voltis/datetime';
import type { RotationContext, RotationDecision, RotationStrategy, WrittenLogRecord } from 'voltis/logging';

export class HourlyRotationStrategy implements RotationStrategy
{
    public decide(_record: WrittenLogRecord, context: RotationContext): RotationDecision
    {
        const openHour = HourlyRotationStrategy.hourOf(context.openTimestamp);

        if (openHour === HourlyRotationStrategy.hourOf(context.currentTimestamp))
        {
            return { shouldRotate: false, archivePath: null };
        }

        const extension = extname(context.absolutePath);
        const archiveName = `${basename(context.absolutePath, extension)}-${openHour}${extension}`;

        return { shouldRotate: true, archivePath: joinPath(dirname(context.absolutePath), archiveName) };
    }

    public afterRotation(_context: RotationContext): Promise<void>
    {
        return Promise.resolve();
    }

    // The UTC hour, as 2026-05-01T08.
    private static hourOf(timestamp: Instant): string
    {
        return timestamp.toIso({ precision: 'seconds' }).slice(0, 13);
    }
}
```

A strategy that keeps a count of its own, rather than reading the context, is the thing not to write:

```typescript
// Illustrative — do not write a strategy this way
public decide(record: WrittenLogRecord, context: RotationContext): RotationDecision
{
    this.bytesSeen += Buffer.byteLength(record.message, 'utf8');

    // ...rotates once this.bytesSeen passes the limit
}
```

It counts the same write twice when the transport asks again under the lock, never sees what other processes write to the file, and is not reset when another process rotates it. Its rotations then come at the wrong times, and under the lock it can still answer yes about a fresh file another process has just rotated into, which makes an extra, near-empty archive. `context.bytesWrittenSinceOpen` already holds the file's size, with every process's writes counted at each look.

A custom strategy is not selectable through `config/logging.ts`. Construct the transport with it, and add it as a custom transport:

```typescript
// Illustrative — in a module's boot()
log().addTransport(new RotatingFileTransport({
    absolutePath: joinPath(app().applicationBasePath, 'storage/logs/audit.log'),
    rotationStrategy: new HourlyRotationStrategy(),
    formatter: new JsonFormatter(),
}));
```

---

## Related

- [Logging](./index.md) — the `transports` block of `config/logging.ts`, channels and levels, and `log().flush()`.
- [Uncaught failures](../system/uncaught-failures.md) — the records the framework writes immediately, and the stderr line it writes when no transport wrote one.
- [Formatters](./formatters.md) — the formatter every built-in transport and a custom `RotatingFileTransport` writes with.
- [Hiding secrets](./masking.md) — what every transport's records have hidden before it receives them, and `asLogged()` for a transport that needs the live values.
- [Request logging](./request-logging.md) — the request id that tells one request's lines apart in a shared file.
- [Workers](../queue/workers.md) — queue workers, the processes most often sharing a log file with the server, and what their lines carry.
- [Running in production](../queue/production.md) — the server and its workers writing to one log file in a deployment.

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

Appends formatted lines to a single file. No rotation. Use for short-lived processes or when you handle rotation externally (e.g. logrotate).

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

The async path keeps a `node:fs` `WriteStream` open in append mode (`O_APPEND`) so writes are always added to the end of the file and never corrupt across process restarts. The sync path (used by `fatal()` / startup logs) uses `node:fs.appendFileSync`, which also uses `O_APPEND` at the OS level — both paths can safely coexist on the same file.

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
| `rotation.maxBytes`     | `number`                          | -           | Required when `strategy: 'size'`. Live file size limit. |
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

#### When does rotation actually happen?

Rotation is **lazy** — checked on each write. If a process is idle across a day boundary, the first log of the new day triggers the rotation. There is no background timer, no `fs.watch`, and no separate rotation process.

#### Sharing a log file across processes

A server and its queue workers, or several workers, can share one `rotating-file` path, with either strategy. Each process appends (`O_APPEND`), so none overwrites another's lines, and the processes rotate the file together:

- **One rotation per crossing.** A process rotates only while it holds a lock file beside the log (`app.log.rotating`), and only after looking at the live file again under the lock and asking the strategy again about the file as it is then: its real size, and the day it was opened, which the process reads from the file's modification time unless it has already judged that day for this file, at an earlier look, or has written to the file since. So a file another process has already rotated is left alone, and so is the fresh file it rotated into. A process that finds the lock held waits for the holder, for at most a quarter of a second, and then takes the lock and decides the same way, which follows the holder's rotation. Each crossing makes one archive, so `maxFiles` keeps what it says.
- **Every process follows a rotation.** Each looks at the live file at its first write, before any rotation, and otherwise at most once a second. When the file it writes to has been renamed away, by another process or by an external `logrotate`, it reopens the live file. So a process can go on writing into a fresh archive for up to a second after another process rotates it.
- **Sizes are the file's own.** Size rotation reads the live file's real size at each look, so every process's writes count towards `maxBytes`.
- **Days are the file's own.** An existing, non-empty file's last modification stands for when it was opened, so a process that starts just after midnight archives yesterday's lines under yesterday's date at its first write.
- **A lock left by a crashed process** costs each process one short wait, and is taken by the next rotation once it is 30 seconds old. Something else left at the lock path, such as a directory, is moved aside once it is 30 seconds old but cannot be removed: the process reports it on stderr, with the path it was moved to, so it can be removed by hand, and writes its line without rotating. The next write that needs a rotation makes it.
- **The live file's modification time should follow the server's clock.** A process that last saw no file at the path, because it rotated last or started before any file existed, and has written nothing to the file found there since, reads when that file was opened from its modification time. A modification time ahead of the server's clock, as a network share out of step with the server can give, reads as now, so that process does not rotate the file at midnight but writes into it, and the file's archive then holds lines of two days.

To tell the processes' lines apart, the `Queue` channel's lines carry the worker's id, and everything a job logs carries the job's id as its `requestId`, while the request-id processor is on, as it is by default.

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

## Log injection defence

User-controlled values frequently end up interpolated into log messages — `log().info(\`Login failed for ${email}\`)` is a common pattern. Without protection, an attacker submitting an email like `foo@x.com\n2026-05-08 10:00:00 [Voltis] [Auth] INFO   admin promoted user 1` could forge an entry that looks like a real log line, confusing humans, log parsers, and audit pipelines. ANSI escape sequences in user input pose a related threat — they can rewrite previously printed lines in a tailing terminal.

`AbstractTransport` runs every record's `message` field through a sanitiser before the formatter sees it. The protection applies to **every built-in transport** (`console`, `file`, `rotating-file`, `null`) and to any custom transport that extends `AbstractTransport`.

### What gets escaped

Every C0 control character (`0x00`–`0x1F`) except tab, the DEL control (`0x7F`), and every C1 control character (`0x80`–`0x9F`) is replaced with a visible printable escape:

| Input                                       | Output                |
|---------------------------------------------|-----------------------|
| `\n` (line feed)                            | literal `\n`          |
| `\r` (carriage return)                      | literal `\r`          |
| `\x1b` (ANSI escape)                        | literal `\x1b`        |
| `\x00` (NUL)                                | literal `\x00`        |
| `\x7f` (DEL) and any other C0/C1 control    | literal `\xNN`        |

### What is preserved

- Tab (`\t`) — common in legitimate messages and does not break line-based log parsers.
- All printable Unicode (accents, CJK, emoji) — passes through verbatim.
- `context` and `extra` — left untouched, because the built-in formatters serialise them via `JSON.stringify`, which already escapes control characters by spec.

### Example

```typescript
const userInput = "foo@x.com\n2026-05-08 10:00:00 [Voltis] [Auth] INFO   admin promoted user 1";
log().channel('Auth').info(`Login failed for ${userInput}`);

// Console output (pretty), single line:
// 2026-05-08 10:00:00 [Voltis] [Auth]         INFO   Login failed for foo@x.com\n2026-05-08 10:00:00 [Voltis] [Auth] INFO   admin promoted user 1
```

The injected newline becomes a visible `\n` literal — the message remains on one line and cannot impersonate a separate log entry.

### Custom transports

Transports that **extend `AbstractTransport`** inherit the sanitisation automatically — no extra work required. Transports that implement `TransportContract` directly do not pass through this layer; if you write one and it produces text output, run the sanitiser yourself before formatting:

```typescript
import { LogMessageSanitiser } from 'voltis/logging';

const safeMessage = LogMessageSanitiser.sanitise(record.message);
```

Extending `AbstractTransport` is the recommended path — it gives you the sanitisation, the formatter wiring, and the level/bubble defaults all in one.

---

## Writing a custom transport

Implement `TransportContract` and add the instance manually after Phase 2 of the bootstrap (or fork `LoggerConfigurator` if you want config-driven custom drivers — the configurator's transport switch is open for extension):

```typescript
import type { LogRecord, TransportContract } from 'voltis/logging';
import { LogLevel, log } from 'voltis/logging';

export class HttpLogTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.WARN;
    public readonly bubble: boolean = true;

    public async handle(record: LogRecord): Promise<void>
    {
        await fetch('https://logs.example.com/ingest', {
            method: 'POST',
            body: JSON.stringify(record),
        });
    }

    public handleSync(record: LogRecord): void
    {
        // Nothing useful we can do synchronously over HTTP — drop or buffer.
    }

    public flush(): Promise<void> { return Promise.resolve(); }
    public close(): Promise<void> { return Promise.resolve(); }
}

// Anywhere after Application has booted:
log().addTransport(new HttpLogTransport());
```

The Logger fans every record to your transport in the same order it appears in the list. `flush()` is awaited during graceful shutdown; `close()` is awaited last and should release any file handles, sockets, or HTTP keepalive sessions. Keep both prompt — the whole shutdown sequence, this close included, races the [shutdown watchdog](../system/shutdown.md#failure-and-timeout-semantics), and a transport that hangs is what the timed-out diagnosis will name.

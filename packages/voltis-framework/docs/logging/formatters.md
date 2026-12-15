# Formatters

A formatter turns a written log record into a string suitable for a transport to write. The logger writes each record once before any transport receives it, every value in its readable form and its [secrets hidden](./masking.md), so a formatter only lays the values out. Voltis ships two built-ins.

---

## `PrettyFormatter`

Designed for terminal output. Emits a single padded-column line per record, optionally followed by an inline context summary and a fully expanded stack trace when an `Error` is attached to `context.error`.

```
2026-05-01T08:36:03.638Z [Voltis] [Server]       INFO   HTTP server started on 127.0.0.1:3000
2026-05-01T08:36:04.182Z [Voltis] [Billing]      WARN   Invoice retry exceeded threshold
  context={ invoiceId=7, attempt=3 }
2026-05-01T08:36:04.331Z [Voltis] [Billing]      ERROR  Payment processing failed
PaymentError: Card declined
    properties={ orderId=42, gatewayCode="card_declined" }
    at processPayment (modules/Billing/PaymentService.ts:42)
    at <anonymous> (modules/Billing/Controllers/PaymentController.ts:18)
    Caused by:
      GatewayTimeoutError: Stripe API timed out after 5s
        at charge (modules/Billing/Gateway/StripeGateway.ts:77)
```

Columns from left to right:

1. **Timestamp** — `YYYY-MM-DD HH:mm:ss` in UTC by default, dimmed. Switch to ISO 8601 with `timestampFormat: 'iso'`, or render in a different zone with `timestampZone`.
2. **Brand** — `[Voltis]`, magenta. Hide by passing `brand: null` to the constructor.
3. **Channel** — cyan, padded to a configurable column width (default 12).
4. **Level** — bold, colour by severity. Padded to 6 characters.
5. **Message** — coloured for `warn`, `error`, `fatal`; uncoloured otherwise.

Subsequent lines for the same record:

- **Context block** — dim, key/value pairs in the form `context={ key="value", ... }`, each value written as the JSON formatter writes it (see [How each value is written](#how-each-value-is-written)). Skipped when both `context` and `extra` are empty.
- **Exception block** — for each `Error` at the top level of `context`, red, in the context's order: its name and message, its [log details](#error-serialisation) on a `properties={ … }` line, its stack frames, then its `cause` chain and the errors an `AggregateError` gathers, each indented below the error it belongs to. The error under `error` starts with its name; one under any other key starts with that key, as in `previous=TimeoutError: timed out`. An error nested inside an object or an array is written inline with the rest of the context.

Every field written from the record is escaped before colour is added, so a logged string always stays within its own record and cannot drive the terminal: an injected line break shows as a visible `\n`. See [Log injection defence](./transports.md#log-injection-defence) for exactly what is escaped.

### Construction

```typescript
import { PrettyFormatter } from 'voltis/logging';
import type { IanaTimeZone } from 'voltis/datetime';

const formatter = new PrettyFormatter({
    channelColumnWidth: 16,
    brand: '[my-app]',
    timestampFormat: 'iso',                          // switch the built-in renderer
    timestampZone: 'Europe/London' as IanaTimeZone,  // ignored when timestampFormat === 'iso'
});
```

| Option                | Type                              | Default                                 | Description                                  |
|-----------------------|-----------------------------------|-----------------------------------------|----------------------------------------------|
| `channelColumnWidth`  | `number`                          | `12`                                    | Width to which `[ChannelName]` is padded.    |
| `brand`               | `string \| null`                  | `'[Voltis]'`                            | Brand prefix. `null` removes it.             |
| `timestampFormat`     | `'human' \| 'iso'`                | `'human'`                               | `'human'` renders `YYYY-MM-DD HH:mm:ss` in `timestampZone`; `'iso'` renders full ISO 8601 with milliseconds in UTC (stable parse target for log aggregators). |
| `timestampZone`       | `IanaTimeZone`                    | `'UTC'`                                 | IANA zone applied to the `'human'` renderer. Ignored when `timestampFormat: 'iso'` or when `renderTimestamp` is supplied. |
| `renderTimestamp`     | `(timestamp: Instant) => string`  | derived from `timestampFormat` / `timestampZone` | Override the timestamp renderer entirely. Receives the `LogRecord.timestamp` (an [`Instant`](../datetime/type-model.md#instant--a-moment-on-the-global-utc-timeline)). When provided, `timestampFormat` and `timestampZone` are ignored. |

If the built-in `timestampFormat` / `timestampZone` levers don't cover the shape you need (e.g. a per-line millisecond column, an embedded request id), supply `renderTimestamp` directly:

```typescript
import type { Instant } from 'voltis/datetime';

const formatter = new PrettyFormatter({
    renderTimestamp: (timestamp: Instant) => timestamp.toIso({ precision: 'seconds' }),
});
```

### Colour handling

Colours are detected automatically:
- `NO_COLOR` env var — disables all colours.
- `FORCE_COLOR` env var — forces colours on.
- TTY detection — disables colours for non-TTY targets such as piped output or CI logs.

You do not need to disable colours manually for non-interactive environments.

---

## `JsonFormatter`

Emits one JSON object per record, suitable for log aggregators and structured search tools.

```json
{
  "ts": "2026-05-01T08:36:04.331Z",
  "level": "error",
  "channel": "Billing",
  "message": "Payment processing failed",
  "context": {
    "error": {
      "name": "PaymentError",
      "message": "Card declined",
      "properties": { "orderId": 42, "gatewayCode": "card_declined" },
      "stack": [
        "processPayment (modules/Billing/PaymentService.ts:42)",
        "<anonymous> (modules/Billing/Controllers/PaymentController.ts:18)"
      ],
      "cause": {
        "name": "GatewayTimeoutError",
        "message": "Stripe API timed out after 5s",
        "stack": ["..."]
      }
    }
  },
  "extra": { "env": "production", "requestId": "01H4..." }
}
```

Output is exactly one line — newlines between records are added by the transport, not the formatter. Every `context` and `extra` value is written as [How each value is written](#how-each-value-is-written) lists, so nothing a log call is given is dropped.

Every string is written as it was logged, and the line is escaped as a whole, so it holds no character that could split it, drive a terminal or reorder how it is displayed, and `JSON.parse(line)` gives each string back unchanged. See [Log injection defence](./transports.md#log-injection-defence).

### Construction

```typescript
import { JsonFormatter } from 'voltis/logging';

const formatter = new JsonFormatter();
```

`JsonFormatter` takes no options.

### Error serialisation

An `Error` anywhere in `context` or `extra` — at the top level, inside an object or an array, or another error's `cause` — is expanded into a structured object:

```typescript
{ name: string, message: string, properties?: { … }, stack: string[], cause?: SerialisedException, errors?: SerialisedException[] }
```

- **`properties`** holds the error's *log details*: its own enumerable fields, such as a system error's `code`, `errno` and `syscall`, or a field your own error class declares. It is left out when there are none.
- **`stack`** is split into an array, one frame per element, with the leading `at ` removed, so downstream tooling can index frames. The error's name and message are removed from the front of the stack whole, so a message that spans several lines never appears among the frames.
- **`cause`** recurses through the full cause chain; a cause that is not an `Error` is written as a `NonErrorThrown` whose message is the value's text.
- **`errors`** holds the errors an `AggregateError` gathers, each expanded the same way.

#### Keeping a field out of the log

Every own field of an error is a log detail unless the error says otherwise. For an error whose field holds a secret or personal data, use `ErrorLogDetails` from `voltis/logging`:

```typescript
// modules/Billing/Application/Exceptions/CardDeclinedException.ts
import { AppException } from 'voltis/exceptions';
import { ErrorLogDetails } from 'voltis/logging';

export class CardDeclinedException extends AppException
{
    public static override readonly displayName: string = 'CardDeclinedException';

    public constructor(public readonly orderId: number, public readonly cardholderEmail: string)
    {
        super(`The card for order ${orderId} was declined.`);
        this.name = 'CardDeclinedException';

        // A log writes the order id, and never the cardholder's address.
        ErrorLogDetails.leaveOut(this, ['cardholderEmail']);
    }
}
```

- `ErrorLogDetails.leaveOut(error, names)` keeps the named fields out of the log and writes every other one. Use it for an error class of your own.
- `ErrorLogDetails.limitTo(error, names)` writes only the named fields, so a field added to the error later stays out too. Use it for an error whose fields you do not control, such as a library's, before you keep it as a `cause`.

Both return the error, keep the field itself on the error for code that catches it, and travel with the error wherever it is thrown or logged. The framework uses them where an error's fields could carry what must never be logged: the Postgres driver's error, kept as a database error's `cause`, is limited to its codes, since its `detail` repeats a row's values ([Database errors](../database/errors.md)); the mail library's error is limited to its codes, since it lists the recipients; a refused mail leaves out the addresses it refused; and a stored hash that could not be parsed leaves out the hash.

> **A library's error is written with all its fields, with its secrets hidden.** An HTTP client's error can carry the request it sent and the response it got. [Masking](./masking.md) hides the fields with secret names, such as an `Authorization` header, and the secrets written inside its strings, such as a password in an address. It cannot find a secret under an ordinary name, and it does not make the error shorter: where you catch such an error and rethrow it or keep it as a `cause`, `ErrorLogDetails.limitTo(error, ['code', 'status'])` writes only the fields that help. [Errors and `ErrorLogDetails`](./masking.md#errors-and-errorlogdetails) compares the two.

---

## How each value is written

The logger writes every value through `LogValueNormaliser` (from `voltis/logging`) once, before any transport receives the record, and then [hides its secrets](./masking.md). Both formatters write what it gives, so a value reads the same in a JSON line and on the console, and whatever a log call is given reaches the line. A value JSON has no form for is written as text.

| Value | Written as |
|-------|------------|
| A string, a boolean, `null`, a finite number | Itself |
| `NaN`, `Infinity`, `-Infinity` | `"[NaN]"`, `"[Infinity]"`, `"[-Infinity]"` |
| `undefined` | `"[undefined]"` — the key is kept |
| A `bigint` | Its decimal digits as text, exact past the safe-integer range: `"9007199254740993"` |
| A symbol | `"Symbol(description)"` |
| A function, a class | `"[Function: retryPayment]"`, `"[Class: Money]"` |
| A `Date` | Its ISO text, or `"[Invalid Date]"` |
| An `Instant`, a `LocalDate` or another datetime primitive, a `URL`, any object with `toJSON()` | What `toJSON()` returns, written by these same rules: `"2026-12-07"` |
| A `RegExp` | Its source: `"/order-\d+/u"` |
| An array, a plain object | Its items, its own enumerable properties |
| An instance of a class | Its own enumerable properties, with its class name first: `{"@class":"Money","amount":5,"currency":"GBP"}` |
| A `Map` | `{"@class":"Map","entries":[["a",1]]}` |
| A `Set` | `{"@class":"Set","values":[1,2]}` |
| A typed array, a `Buffer` | `{"@class":"Buffer","length":2,"values":[97,98]}` |
| An `ArrayBuffer`, a `DataView` | `{"@class":"ArrayBuffer","byteLength":8}` |
| A `File` | Its name, size, type and last change, never its contents: `{"@class":"File","name":"notes.txt","size":5,"type":"text/plain","lastModified":"2026-12-07T09:00:00.000Z"}` |
| A `Blob` | Its size and type, never its contents: `{"@class":"Blob","size":3,"type":"text/csv"}` |
| A `Promise`, a `WeakMap`, a `WeakSet`, a `WeakRef` | `"[Promise]"` and so on, since their contents cannot be read |
| An `Error` | As [Error serialisation](#error-serialisation) describes |

Nothing is left out without a placeholder saying so:

- An object that contains itself is written as `"[Circular: Order]"` where it recurs. An object that appears twice without containing itself is written both times.
- An object nested more than 10 objects deep is written as `"[Nested more than 10 objects deep: Order]"`.
- Past 1,000 items in one array, object, `Map`, `Set` or typed array, the rest are counted: `"[24 more items not shown]"`.
- A value that throws when it is read — a getter, a `toJSON()`, a revoked proxy — is written as `"[Unreadable: RangeError: total is not loaded]"`, and the rest of the record is still written.
- A message passed as something other than a string, from code the types do not check, is written as its text.

A class instance is written as its own enumerable properties: the getters its class declares, which live on its prototype, are never run, since reading one can run code with effects of its own. So a class that keeps its data in `#private` fields, or reads it through getters, is written as its class name alone, `{"@class":"Account"}`. Give such a class a `toJSON()` method that returns what a log should show; the logs write what it returns, as they do for a `Date` or a `URL`.

### Class names in a production build

A production build minifies your code (`bun voltis build --minify`), which shortens class and function names to a letter or two. A class instance logged from a build would show `"@class":"a"`, and a function `"[Function: b]"`, where development shows the real names.

The logs read a class's own static `displayName` before its name, so give one to a class whose instances you log and whose name you want to read in production logs, such as a value object or a DTO class:

```typescript
// Illustrative — a class whose instances you log
export class Money
{
    public static readonly displayName = 'Money';

    public constructor(public readonly amount: number, public readonly currency: string) {}
}
```

It is optional: a class without one is still logged with all its fields, and only its name is shortened in a build. A `displayName` is read only from the class itself, never inherited, so a subclass declares its own.

An error needs none for the logs: it is written with its `name`, which an error class sets from a string in its constructor (`this.name = 'CardDeclinedException'`), and a string survives minification.

---

## Choosing per transport

Formatter choice lives on each transport:

```typescript
transports: [
    { driver: 'console', format: 'pretty' },                       // terminal
    { driver: 'rotating-file', path: 'storage/logs/app.log',
      rotation: { strategy: 'daily' }, format: 'json' },           // file aggregator-ready
]
```

The logger writes each record once, and each transport's formatter formats that same written record, so a single log call produces both a pretty terminal line and a JSON file entry.

---

## Writing a custom formatter

Implement `FormatterContract` and pass it to a transport that accepts a formatter (every built-in transport except `null` does). `format()` receives a `WrittenLogRecord`, whose `context` and `extra` already hold every value in the form [How each value is written](#how-each-value-is-written) lists, with its secrets hidden:

```typescript
import type { FormatterContract, NormalisedLogValue, WrittenLogRecord } from 'voltis/logging';
import { LogMessageSanitiser } from 'voltis/logging';

export class LogfmtFormatter implements FormatterContract
{
    // Every field below is escaped, so the transport hands each record over unchanged.
    public readonly escapesUnsafeCharacters: boolean = true;

    public format(record: WrittenLogRecord): string
    {
        const segments: string[] = [
            `level=${record.levelName.toLowerCase()}`,
            `channel=${LogMessageSanitiser.sanitise(record.channel)}`,
            `msg=${this.quote(record.message)}`,
        ];

        for (const [key, value] of Object.entries(record.context))
        {
            segments.push(`${LogMessageSanitiser.sanitise(key)}=${this.quote(value)}`);
        }

        return segments.join(' ');
    }

    private quote(value: NormalisedLogValue): string
    {
        // Every value is already plain JSON, so JSON.stringify writes it whole.
        return LogMessageSanitiser.sanitiseJson(JSON.stringify(value));
    }
}
```

An error in a written record is a `SerialisedException`, its name, message, log details and stack frames. `LogValueNormaliser.isSerialisedException(value)` tells one from a plain object with the same keys, which is how the pretty formatter finds the errors it writes as blocks. A formatter that needs the live values reads them from `record.asLogged()`, where nothing is masked, so it never writes them ([Custom transports and formatters](./masking.md#custom-transports-and-formatters)).

`escapesUnsafeCharacters` tells the transport whether your formatter escapes the characters that could forge a log line, drive a terminal or reorder a displayed line (the ones listed under [Log injection defence](./transports.md#log-injection-defence)):

- **`true`** — the formatter escapes every field it writes, and the transport hands it each record exactly as the logger wrote it. Escape text with `LogMessageSanitiser.sanitise()`, and the output of `JSON.stringify` with `LogMessageSanitiser.sanitiseJson()`, which leaves the value parsing back unchanged.
- **`false`** — the transport escapes the record's `message` with `LogMessageSanitiser.sanitise()` before your formatter sees it. Every other field reaches the output as your formatter writes it.

Custom formatters are not currently selectable through `config/logging.ts` — wire them by constructing the transport manually and adding it via `log().addTransport(...)` after Phase 2 of the bootstrap.

---

## Related

- [Transports](./transports.md) — where each transport's formatter is chosen, and the log injection defence every built-in formatter applies.
- [Logging](./index.md) — the `transports` block of `config/logging.ts`, channels and levels, and logging an error under `context.error`.
- [Request logging](./request-logging.md) — the line each request writes, and the request id that tells one request's lines apart in a shared file.
- [Database errors](../database/errors.md) — what a log writes of a database error, and of the driver error it keeps as its `cause`.
- [Hiding secrets](./masking.md) — what the logger hides in every record before a formatter receives it, and how `ErrorLogDetails` and masking divide the work.

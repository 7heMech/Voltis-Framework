# Formatters

A formatter turns a `LogRecord` into a string suitable for a transport to write. Voltis ships two built-ins.

---

## `PrettyFormatter`

Designed for terminal output. Emits a single padded-column line per record, optionally followed by an inline context summary and a fully expanded stack trace when an `Error` is attached to `context.error`.

```
2026-05-01T08:36:03.638Z [Voltis] [Server]       INFO   HTTP server started on 0.0.0.0:80
2026-05-01T08:36:04.182Z [Voltis] [Billing]      WARN   Invoice retry exceeded threshold
  context={ invoiceId=7, attempt=3 }
2026-05-01T08:36:04.331Z [Voltis] [Billing]      ERROR  Payment processing failed
    PaymentError: Card declined
      at processPayment (modules/Billing/PaymentService.ts:42)
      at <anonymous> (modules/Billing/Controllers/PaymentController.ts:18)
```

Columns from left to right:

1. **Timestamp** — `YYYY-MM-DD HH:mm:ss` in UTC by default, dimmed. Switch to ISO 8601 with `timestampFormat: 'iso'`, or render in a different zone with `timestampZone`.
2. **Brand** — `[Voltis]`, magenta. Hide by passing `brand: null` to the constructor.
3. **Channel** — cyan, padded to a configurable column width (default 12).
4. **Level** — bold, colour by severity. Padded to 6 characters.
5. **Message** — coloured for `warn`, `error`, `fatal`; uncoloured otherwise.

Subsequent lines for the same record:

- **Context block** — dim, key/value pairs in the form `context={ key="value", ... }`. Skipped when both `context` and `extra` are empty.
- **Exception block** — full multi-line stack trace, red. Walks the `cause` chain so wrapped errors keep their full context.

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

Output is exactly one line — newlines between records are added by the transport, not the formatter.

Every string is written as it was logged, and the line is escaped as a whole, so it holds no character that could split it, drive a terminal or reorder how it is displayed, and `JSON.parse(line)` gives each string back unchanged. See [Log injection defence](./transports.md#log-injection-defence).

### Construction

```typescript
import { JsonFormatter } from 'voltis/logging';

const formatter = new JsonFormatter();
```

`JsonFormatter` takes no options.

### Error serialisation

Any `Error` anywhere in `context` or `extra` is expanded into a structured object via `ExceptionFormatter`:

```typescript
{ name: string, message: string, stack: string[], cause?: SerialisedException }
```

Stack frames are split into an array (one frame per element, with the leading `at ` prefix removed) so downstream tooling can index them. The error's name and message are removed from the front of the stack whole, so a message that spans several lines never appears among the frames. The `cause` field recurses through the full cause chain.

This applies to nested values too — `context.causes = [error1, error2]` will serialise both inside the array.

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

The same `LogRecord` is formatted by each transport's formatter independently, so a single log call produces both a pretty terminal line and a JSON file entry.

---

## Writing a custom formatter

Implement `FormatterContract` and pass it to a transport that accepts a formatter (every built-in transport except `null` does):

```typescript
import type { FormatterContract, LogRecord } from 'voltis/logging';
import { LogMessageSanitiser } from 'voltis/logging';

export class LogfmtFormatter implements FormatterContract
{
    // Every field below is escaped, so the transport hands each record over unchanged.
    public readonly escapesUnsafeCharacters: boolean = true;

    public format(record: LogRecord): string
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

    private quote(value: unknown): string
    {
        // `JSON.stringify` returns `undefined` for a function or a symbol.
        const serialisedValue: string | undefined = JSON.stringify(value);

        return LogMessageSanitiser.sanitiseJson(serialisedValue ?? '"[unserialisable]"');
    }
}
```

`escapesUnsafeCharacters` tells the transport whether your formatter escapes the characters that could forge a log line, drive a terminal or reorder a displayed line (the ones listed under [Log injection defence](./transports.md#log-injection-defence)):

- **`true`** — the formatter escapes every field it writes, and the transport hands it each record exactly as it was logged. Escape text with `LogMessageSanitiser.sanitise()`, and the output of `JSON.stringify` with `LogMessageSanitiser.sanitiseJson()`, which leaves the value parsing back unchanged.
- **`false`** — the transport escapes the record's `message` with `LogMessageSanitiser.sanitise()` before your formatter sees it. Every other field reaches the output as your formatter writes it.

Custom formatters are not currently selectable through `config/logging.ts` — wire them by constructing the transport manually and adding it via `log().addTransport(...)` after Phase 2 of the bootstrap.

---

## Related

- [Transports](./transports.md) — where each transport's formatter is chosen, and the log injection defence every built-in formatter applies.
- [Logging](./index.md) — the `transports` block of `config/logging.ts`, channels and levels, and logging an error under `context.error`.
- [Request logging](./request-logging.md) — the line each request writes, and the request id that tells one request's lines apart in a shared file.

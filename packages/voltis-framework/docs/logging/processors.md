# Processors

Processors are middleware for log records. Every processor runs once per record, in registration order, **before** any transport is invoked. They typically attach metadata to `record.extra` (request id, memory snapshot, environment name, source location, …) without mutating the immutable parts of the record.

This is what makes structured request logging possible — your HTTP layer enters an async-context frame at the start of every request, and every log call made anywhere downstream automatically carries that request id without manual threading.

---

## Built-ins

Configure each processor in `config/logging.ts:processors`. All are class instances under the hood.

```typescript
processors: {
    introspection: false,
    memory: false,
    env: true,
    requestId: true,
    timestamp: false,
}
```

### `EnvProcessor`

Attaches `extra.env` with the current `app.environment` value.

Reads from the global config repository at log time so any runtime change propagates immediately. If the config repository is not yet bootstrapped (rare — only Phase 1 startup logs hit this branch) the lookup is skipped and a one-line diagnostic is written to stderr. Calling `log()` inside the processor would risk recursive dispatch through the same processor pipeline, so `console.error` is used as the last-resort surface instead.

```typescript
processors: { env: true }
```

Output (in JSON formatter):

```json
"extra": { "env": "production" }
```

Default: **on**.

---

### `MemoryProcessor`

Attaches a snapshot of the process's memory usage:

```json
"extra": { "memory": { "rss": 31457280, "heapUsed": 12345678 } }
```

Costs one syscall per record (`process.memoryUsage()`), so disabled by default. Turn on per-environment when memory pressure is being investigated.

```typescript
processors: { memory: true }
```

Default: **off**.

---

### `RequestIdProcessor`

Reads from a per-request `AsyncLocalStorage` frame and attaches `extra.requestId`. The frame is populated by the HTTP kernel for each request, with [the request's id](../core-concepts/http/request.md#the-requests-id), by the framework for each attempt at a queue job, with the job's id ([Workers](../queue/workers.md)), or by calling `log().runWithRequestId(id, fn)` directly for other background work (cron tasks, scripts, etc.). The same id is readable in code as `log().currentRequestId()` (`null` outside a scope, or when the processor is off) — which is how the database module's [statement annotations](../database/monitoring.md#statement-annotations) carry it to the server as `request_id`.

```typescript
processors: { requestId: true }
```

Output:

```json
"extra": { "requestId": "01H4PJK7..." }
```

Default: **on**. Records emitted outside any request frame simply omit `requestId`.

See [request-logging.md](./request-logging.md) for the request log, whose record names the same id.

---

### `IntrospectionProcessor`

Walks the current stack trace and attaches the originating call site's file/line/function as `extra.source`:

```json
"extra": { "source": { "file": "/abs/path/RouteCollection.ts", "line": 84, "function": "match" } }
```

The walker skips frames originating from inside the Logging module itself (Logger, ChannelLogger, LogQueue, processor pipeline) so the reported call site is always the user-meaningful one.

`new Error().stack` is relatively cheap on V8, but not free, and the result is rarely useful for routine logs. **Disabled by default.** Turn on per-environment (typically just locally) when chasing down "where did this log come from?".

```typescript
processors: { introspection: true }
```

Default: **off**.

---

### `TimestampProcessor`

Attaches `extra.tsHiRes` with a sub-millisecond reading from `performance.now()`. Useful for relative ordering and duration calculations within a single process run.

The record's primary `timestamp` (an [`Instant`](../datetime/type-model.md#instant--a-moment-on-the-global-utc-timeline) sourced from the framework's bound `Clock`) is set at record creation by the Logger and is always present — `TimestampProcessor` only adds the high-resolution complement. A frozen clock in tests produces deterministic record timestamps automatically.

```typescript
processors: { timestamp: true }
```

Default: **off**.

---

## Order matters

Processors run in registration order. The configurator adds built-ins in this order:

1. `TimestampProcessor` (if enabled)
2. `EnvProcessor`
3. `MemoryProcessor` (if enabled)
4. `RequestIdProcessor` (the live frame holder, which the HTTP and job kernels open a frame on)
5. `IntrospectionProcessor` (if enabled, last because it is the most expensive)

Any processor you add manually via `log().addProcessor(...)` runs *after* the built-ins.

---

## Writing a custom processor

Implement `ProcessorContract`:

```typescript
import type { LogRecord, ProcessorContract } from 'voltis/logging';
import { log } from 'voltis/logging';

export class TraceIdProcessor implements ProcessorContract
{
    public process(record: LogRecord): LogRecord
    {
        const traceId = currentOpenTelemetryTraceId();

        if (traceId !== null)
        {
            record.extra.traceId = traceId;
        }

        return record;
    }
}

// Anywhere after Application has booted:
log().addProcessor(new TraceIdProcessor());
```

Mutating `record.extra` is the idiomatic shape — the rest of the record is `Readonly<...>` for a reason. Returning the same record (rather than a new one) is the common case; the return type allows wrapping/replacement for advanced uses.

### When does processor work happen?

Processors run **at enqueue time**, not at drain time. This means:

- Records are stamped with the current state of `extra` *before* they wait in the queue. If you log a record now and reconfigure processors before the queue drains, the queued record keeps the metadata it was stamped with.
- Heavy processors slow down the call site, not the drain loop. Keep processors cheap; if you need expensive enrichment, do it asynchronously inside a custom transport instead.

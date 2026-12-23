# Request size limits

Every Voltis app caps the size of incoming request bodies. The cap puts the **worst-case memory cost of a single request** under your control: without one, a single oversized-but-valid JSON payload is buffered and parsed in full before any schema rule, controller, or middleware can reject it. With one, an oversized body is rejected with **`413 Payload Too Large`** before it reaches your code — and before the framework parses a single byte of it.

The limit is **secure by default and configurable at two levels**:

- **Globally** — `http.maxBodySize` in `config/http.ts` (the create-voltis template ships 16 MiB).
- **Per route** — `.maxBodySize(...)` on any route or route group, which may be **stricter or larger** than the global. A generous upload endpoint never loosens the cap for the rest of the app.

## Quick start

`config/http.ts` is a required config file, and `maxBodySize` is its one required value — boot fails loudly without it.

```typescript
// config/http.ts
import { env } from 'voltis/config';
import { ByteSize } from 'voltis/utilities';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    // The app-wide request-body cap, in bytes. 16 MiB by default.
    maxBodySize: env<number>('HTTP_MAX_BODY_SIZE', ByteSize.mebibytes(16)),
};
```

```typescript
// env.schema.ts
HTTP_MAX_BODY_SIZE: { type: 'number', default: 16777216 },
```

Override per environment through the env var — the value is always a plain number of bytes:

```bash
# .env — tighten a JSON-only API to 1 MiB
HTTP_MAX_BODY_SIZE=1048576
```

Routes that legitimately need a different cap declare their own:

```typescript
// A strict webhook endpoint — far below the global cap:
router.post('/webhooks/github', WebhookController.receive)
    .maxBodySize(ByteSize.kibibytes(64));

// A generous import endpoint — above the global cap:
router.post('/imports', ImportController.store)
    .maxBodySize(ByteSize.mebibytes(64));
```

That is the whole API. Oversized requests now receive a `413` and your handlers never see them.

---

## The `ByteSize` helper

Byte counts read better as intent than as arithmetic. `ByteSize` (a general-purpose utility exported from `voltis/utilities`) turns IEC binary units into plain numbers:

| Method | Returns |
| --- | --- |
| `ByteSize.bytes(512)` | `512` |
| `ByteSize.kibibytes(64)` | `65536` |
| `ByteSize.mebibytes(16)` | `16777216` |
| `ByteSize.gibibytes(1)` | `1073741824` |

Every method returns a plain `number`, so raw byte counts are accepted anywhere a `ByteSize` value is — `maxBodySize: 16777216` and `maxBodySize: ByteSize.mebibytes(16)` are identical. See [ByteSize](../../utilities/byte-size.md) for the full reference (fractional values, validation, `isPositiveByteCount()`).

---

## How a limit is chosen for a request

Each request is checked against its route's **effective limit**:

> effective limit = the route's `.maxBodySize(...)` override, or `http.maxBodySize` when the route declares none.

Overrides nest predictably:

- **Route groups** accept a `maxBodySize` option that applies to every route inside.
- **Inheritance is closest-wins** (like a group's `domain`): a nested group's option overrides its parent's, and a route-level `.maxBodySize(...)` overrides any group.
- **Sibling isolation:** one route's override never leaks to other routes, inside or outside its group.

```typescript
router.group({ prefix: '/api', maxBodySize: ByteSize.mebibytes(2) }, (group) =>
{
    group.post('/notes', NotesController.store);          // 2 MiB (group)
    group.post('/avatar', AvatarController.store)
        .maxBodySize(ByteSize.mebibytes(8));              // 8 MiB (route override)

    group.group({ prefix: '/bulk', maxBodySize: ByteSize.mebibytes(32) }, (bulk) =>
    {
        bulk.post('/import', ImportController.store);     // 32 MiB (nested group)
    });
});

router.post('/feedback', FeedbackController.store);      // 16 MiB (global default)
```

An invalid limit — zero, negative, fractional, `NaN`, or beyond the safe-integer range — is rejected **at registration time** with `InvalidBodySizeLimitError`, so a typo surfaces at boot rather than as a misbehaving route in production.

---

## How enforcement works

Four layers share the work. You configure one number; the layers exist so the limit holds whatever shape the request arrives in:

| Layer | When it fires | What it catches |
| --- | --- | --- |
| **Declared-size check** | After routing, before middleware — without buffering a byte | A body whose `Content-Length` honestly declares more than the effective limit |
| **Body-read check** | The moment any buffered body read materialises the bytes — before any parsing or validation | A body whose `Content-Length` was absent (chunked transfer) or untruthful |
| **Streamed per-chunk check** | On every chunk a [`request.bodyStream()`](./request-body-streaming.md) consumer reads | A streamed body crossing the effective limit — rejected mid-stream, within one chunk of the limit, without materialising the rest |
| **Bun transport ceiling** | At the transport — before the framework runs for a declared size, mid-read for a chunked body | Anything more than 4 MiB beyond `max(http.maxBodySize, largest route override)` — see [the server ceiling](#the-transport-ceiling) |

Three properties are worth internalising:

- **Nothing oversized is ever parsed or validated.** The body-read check sits beneath every body accessor — `request.json()`, `request.text()`, `request.xml()`, `request.formData()`, `request.bytes()`, the typed `request.body.*` accessors, and `request.validate(...)` — and fires on the **actual** byte count before `JSON.parse`, the XML parser, the multipart decoder, or a single schema rule runs. An oversized body produces a `413` — never a `422` validation failure, and never a `400` malformed-body wrap.
- **Media-type refusal outranks the size cap.** The `Content-Type` guards on `request.validate(...)`, `request.xml()`, and `request.formData()` run **before any bytes are buffered**, so a request that is both the wrong type and oversized is refused as a `415` without the body ever being read — see [Exceptions — raised by the framework](../exceptions.md#raised-by-the-framework).
- **Middleware is protected too.** The declared-size check runs and the body-read layer is armed **before** the middleware stack, so middleware that reads the body gets the same guarantees as handlers.

The boundary is inclusive: a body of exactly the effective limit is allowed.

The responses below come from a route with a 2 MiB limit. The 5 MiB body stays inside the [transport ceiling](#the-transport-ceiling), which always sits at least 4 MiB above a route's limit; beyond the ceiling, Bun answers first with its own terse `413`.

```bash
# Declared oversized (Content-Length) — rejected before any buffering:
curl -X POST --data @big.json -H 'Accept: application/json' https://app.test/api/notes
# -> 413 {"code":"payload_too_large","message":"413 The declared request body size of
#         5242880 bytes exceeds the 2097152-byte limit for this route."}

# Chunked, no Content-Length — rejected at the body read, on actual bytes:
curl -X POST -H 'Transfer-Encoding: chunked' --data @big.json https://app.test/api/notes
# -> 413 {"code":"payload_too_large","message":"413 The request body of 5242880 bytes
#         exceeds the 2097152-byte limit for this route."}

# Chunked to a route consuming request.bodyStream() — rejected mid-stream, per chunk:
# -> 413 {"code":"payload_too_large","message":"413 The streamed request body exceeded
#         the 2097152-byte limit for this route after 2101248 bytes."}
```

Each layer's message names its own path — "declared", "The request body of N bytes", "The streamed request body" — so a `413` in your logs or tests always says which check fired.

---

## The 413 response

Every framework layer throws `PayloadTooLargeException` (exported from `voltis/http`), which renders through the standard negotiated error pipeline:

- **JSON clients** (`Accept: application/json`, AJAX) receive the stable error envelope:

  ```json
  { "code": "payload_too_large", "message": "413 The declared request body size of 2000 bytes exceeds the 1024-byte limit for this route." }
  ```

- **Browsers / HTML clients** receive the framework's built-in error page with the same message.

Like every 4xx, the rejection is **not logged** by the default exception handler — an attacker posting oversized bodies cannot flood your logs. That includes a body Bun cuts off at the [transport ceiling](#the-transport-ceiling). If you want custom rendering or reporting (an abuse signal, say), map it like any other HTTP exception:

```typescript
// bootstrap/HttpKernel.ts (excerpt) — Illustrative: assumes your own handler class.
{ exceptions: [PayloadTooLargeException], handler: PayloadAuditHandler }
```

## The transport ceiling

At server start, Voltis forwards a single hard ceiling to Bun's HTTP runtime (`maxRequestBodySize`):

> ceiling = max(`http.maxBodySize`, the largest route `.maxBodySize(...)` override) + 4 MiB

The largest limit makes a generous upload route *admissible at the transport* while the kernel still enforces each route's own effective limit. The fixed 4 MiB margin keeps the answer with Voltis. Bun answers a body beyond the ceiling itself, with a terse `413` that no hook can change, so the ceiling has to sit above every route's limit for the framework's negotiated envelope to answer first. Bun also takes body bytes off the socket ahead of your handler — under 3 MiB, however slowly the handler reads — and the margin clears that lead, so the framework's own checks always see an oversized body first.

Beyond the ceiling, Bun answers:

- A body whose `Content-Length` declares more than the ceiling is refused before the framework runs.
- A chunked body is cut off as it crosses the ceiling. Bun never hands over a byte past it: the read in progress fails, whether buffered or streamed, and Bun answers the client with its own `413`. The failed read surfaces in your code as `PayloadTooLargeException`, and `request.signal` does not abort, since the client did not leave. So the request unwinds as the client error it is, and nothing is logged by default; whatever the framework renders for it is discarded.

In practice, clients only see Bun's terse form for bodies more than 4 MiB beyond your largest configured limit; everything between an effective limit and the ceiling gets the framework's response.

---

## The shape of a JSON body

The byte cap bounds how large a body is, not how much work it takes to read. A JSON body well inside 16 MiB can nest thousands of levels deep or hold millions of values, and the framework walks every value of a JSON body more than once before your handler runs: the check for keys that could change an object's prototype, the [input transforms](./input-transforms.md), and the freeze that makes the parsed body read-only. Each walk runs on the server's one thread, so while it runs, no other request is answered.

So a JSON body is held to two limits on its shape as soon as it is parsed, before anything else reads it:

| Setting | Default | Counts |
| --- | --- | --- |
| `jsonBody.maxDepth` | 64 | Arrays and objects nested one inside another: `[[1]]` is 2, a lone string or number 0 |
| `jsonBody.maxValues` | 100,000 | Every value in the body, each array, object, string, number, boolean and `null`, the outermost included |

A body past either limit is refused with **`400 Bad Request`** and the code `malformed_input`, and the handler never runs. The client is told which limit its body broke, never the limit's value or its setting:

```json
{ "code": "malformed_input", "message": "400 The request body nests arrays and objects more deeply than this server accepts." }
```

A refusal is an `InputLimitExceededException`, a `MalformedInputException` that names the setting and its value (`limitSetting`, `limit`), so a handler mapped to either class claims it. The default handler records each one at debug level, with the setting and its value, so a request your application should accept, refused by a limit set too low, can be found in the log.

The defaults sit well above what a form or an ordinary API call sends. A route that takes large batches in one request, such as an import of many thousands of rows, may need a higher `maxValues`:

```typescript
// config/http.ts
export const httpConfig: HttpConfigShape = {
    // …
    jsonBody: {
        maxDepth: 64,
        maxValues: 500_000,
    },
};
```

The block is optional: leave it out, or leave a key out, and the default applies. The limits apply to every route, so raising one for a single route raises it for all; a route that takes a very large batch is often better served by streaming the body with [`request.bodyStream()`](./request-body-streaming.md). A form body and a query string have limits of their own, `http.bracketExpansion` (see [Input expansion](./input-expansion.md)), and an XML body's parser limits its nesting itself.

---

## Caveats and current limits

- **The buffered accessors materialise the full body before your handler reads it.** `json()`, `text()`, and friends buffer once and memoise; the cap bounds how large that buffer can be. For payloads that should never be buffered at all, [`request.bodyStream()`](./request-body-streaming.md) reads chunk by chunk under the same per-route limit, with memory bounded to the limit plus one in-flight chunk.
- **On the buffered path, chunked or untruthfully-declared bodies transiently buffer up to the ceiling, not the route's limit.** The body-read check fires on actual bytes *after* they arrive, so a chunked body can occupy up to the transport ceiling (your largest limit plus 4 MiB) in memory before its `413` — parsing and validation are still fully protected by the route's effective limit. The streamed path does not share this gap: its per-chunk check rejects the moment the effective limit is crossed. Bringing the same mid-buffer rejection to the buffered accessors is planned.
- **One generous route raises the transport ceiling for transient buffering everywhere.** Declaring `.maxBodySize(ByteSize.gibibytes(1))` on an upload route lifts the ceiling to 1 GiB plus the 4 MiB margin, server-wide — every other route still rejects at its own effective limit before parsing, but a chunked body aimed at any route can buffer up to the ceiling first. Keep the largest override as small as the feature genuinely needs.
- **The limit is method-blind, but enforcement needs something to measure.** A request declaring a `Content-Length` over the effective limit is rejected regardless of method — `GET` included — and so is any body actually read by middleware or a handler. A chunked body that **no code ever reads** is never measured by the framework, and nothing in it is ever parsed. Bun still counts it at the transport: a response sent before the body crosses the ceiling goes out normally, but once the body crosses the ceiling Bun answers with its own terse `413` instead. A bodyless request can never trip the limit.
- **`validation.maxArrayItems` and `validation.maxStringLength` are different guards, and all of them matter.** The body cap bounds *bytes buffered and parsed*, and the [JSON body limits](#the-shape-of-a-json-body) how deeply a JSON body nests and how many values it holds in all; the validation guards bound what one field of the parsed body may hold before any rule reads it: the item cap the *items* of an array, the [string ceiling](../../validation/schemas-and-fields.md#framework-level-string-ceiling) the *characters* of a string (65,536 by default). A 50 MiB JSON object with a three-element array is the body cap's problem; a 100 KiB body with a million-element array is the item cap's; a 1 MiB body holding one 1 MiB string is the string ceiling's.

---

## Boot validation

`maxBodySize` and the JSON body limits are validated at boot, before the server accepts traffic:

| Problem | Error at boot |
| --- | --- |
| `config/http.ts` missing entirely | `HttpConfigMissingError` |
| `maxBodySize` missing, zero, negative, fractional, `NaN`, or a numeric string | `InvalidBodySizeLimitError` |
| `jsonBody.maxDepth` or `jsonBody.maxValues` present but not a positive whole number | `InvalidJsonBodyLimitError` |

There is no framework-side fallback value: a missing or malformed cap stops the boot with a message naming the key and the fix, rather than silently starting the server on a number you did not choose.

---

## Related

- [Request](./request.md) — the body accessors (`request.json()`, `request.body.*`, `request.validate(...)`) that the body-read layer protects.
- [Request body streaming](./request-body-streaming.md) — `request.bodyStream()` and the per-chunk enforcement layer: the same effective limit, applied mid-stream with bounded memory.
- [Input transforms](./input-transforms.md) — the other body-layer step: kernel-declared normalisation of the parsed body, applied after this `413` cap and the JSON body limits, and before the handler.
- [Input expansion](./input-expansion.md) — the limits a form body and a query string have in place of the JSON body limits, `http.bracketExpansion`, and the same `400 malformed_input`.
- [Trusted proxies and forwarded headers](./trusted-proxies.md) — the other settings living in the same `config/http.ts`, and the same fail-loud boot posture.
- [Form Requests](../../validation/form-requests.md) — whole-payload validation via `request.validate()`; oversized bodies are rejected `413` before any rule runs.
- [Schemas and fields — framework-level string ceiling](../../validation/schemas-and-fields.md#framework-level-string-ceiling) — the per-field guard inside the body cap: how long one string may be before any rule reads it.
- [HTTP server](../../servers/http.md) — the Bun runtime the transport ceiling is applied to at `app.run()`.
- [Exception handling](../exception-handling.md) — mapping `PayloadTooLargeException` to a custom handler for bespoke rendering or abuse reporting.
- [ByteSize](../../utilities/byte-size.md) — the full reference for the byte-count helper used throughout this page.
- [Config and env in production](../../deployment/config-and-env-in-production.md) — how `HTTP_MAX_BODY_SIZE` and `config/http.ts` reach a deployed, compiled app.
- [Security response headers](./security-headers.md) — the other optional `config/http.ts` block with secure defaults and per-route overrides, stamped on every response.

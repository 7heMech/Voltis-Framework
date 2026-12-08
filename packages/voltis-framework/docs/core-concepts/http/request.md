# Request

The request object — reachable in every handler and middleware as `context.request` — is your typed window onto an incoming HTTP request. It exposes three input sources (query string, request body, and route parameters) through one consistent vocabulary, plus the raw underlying values whenever you need them.

The design has a single guiding principle: **typed accessors are the ergonomic default, and raw access is always preserved.** Reaching for `request.query.as("page", v.number())` should be the obvious first move, but `request.url.searchParams` and `request.json()` never go away. The convenience layer sits on top of the raw values — it is not a wall in front of them.

> **Request input is immutable.** It is a read-only record of what the client sent — you read it, you never rewrite it. To reshape inbound data use an [input transform](./input-transforms.md); to carry data you computed use the [`context` state map](./context.md#the-state-map). See [Immutable request input](./immutable-input.md) for the full model and the move away from the Express / Laravel mutate-in-place habit.

---

## The three input sources

Every request carries up to three kinds of input, and the request object gives each one the same method family so you only learn the vocabulary once:

| Source | Accessor | Where the data comes from |
| --- | --- | --- |
| Query string | `request.query.*` | The `?key=value` pairs after the path |
| Request body | `request.body.*` | The parsed JSON / form / multipart payload |
| Route parameters | `request.params`, `request.param()`, `request.paramAs()` | The `:id` segments matched by the router |

All three support the same shared verbs — `get`, `has`, `filled`, `only`, `except`, `all`, and the typed `as` / `tryAs` — with one important asymmetry covered below: **query accessors are synchronous, body accessors are asynchronous.**

---

## Query input

`request.query` returns a `QueryInputs` instance wrapping the parsed query string. Every value in a query string is a string on the wire, so leaves are always strings; the typed `as` / `tryAs` methods coerce and validate. Bracket-notation keys (`filter[status]`, `tags[]`) are expanded into a nested object / array view — see [Input expansion](./input-expansion.md).

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class SearchControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        const term = context.request.query.get("q");          // string | null
        const includeArchived = context.request.query.has("archived");

        return context.response.json({ term, includeArchived });
    }
}

export const SearchController = bindController(SearchControllerDefinition);
```

### Query accessors (synchronous)

Bracket-notation keys are expanded into a nested view (see [Input expansion](./input-expansion.md)), and the accessors split into two families: `get` / `all` / `only` / `except` read that **expanded** view, while `getAll` / `has` / `filled` read the **raw flat** params — so repeated-key and literal-key access is unaffected by nesting.

| Method | Returns | Behaviour |
| --- | --- | --- |
| `get(name)` | `QueryValue \| null` | The expanded value — a string for a flat key, a nested object / array for a bracketed one; `null` when absent |
| `getAll(name)` | `string[]` | Every **raw** value for a repeated flat key, in URL order; `[]` when absent |
| `has(name)` | `boolean` | **Raw**: `true` even for an empty value (`?foo=` or bare `?foo`) |
| `filled(name)` | `boolean` | **Raw**: `true` only when present **and** non-empty |
| `only(names)` | `Readonly<Record<string, QueryValue>>` | Frozen projection of the expanded view to the named keys; missing keys omitted |
| `except(names)` | `Readonly<Record<string, QueryValue>>` | Frozen projection of the expanded view minus the named keys |
| `all()` | `Readonly<Record<string, QueryValue>>` | The full expanded view as a frozen record |

The raw accessors never throw; the expanded ones surface a `400` only when the query string breaches a structural limit (see [Input expansion](./input-expansion.md#when-a-payload-is-too-complex-400-malformed_input)) or holds a key that could change an object's prototype (see [A key that could change a prototype](./input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key)). The projection methods return frozen objects — treat them as read-only snapshots. (`QueryValue` is `string | readonly QueryValue[] | { readonly [key: string]: QueryValue }`, exported from `voltis/http`.)

### Repeated keys: `getAll()` is the only every-value accessor

For a genuinely repeated bare key like `?tag=a&tag=b&tag=c`, the expanded accessors all collapse to the **last** value, and `getAll()` is the one that preserves every occurrence:

```typescript
// URL: /posts?tag=a&tag=b&tag=c
const last = context.request.query.get("tag");         // "c"           — expanded view, last-wins
const every = context.request.query.getAll("tag");     // ["a","b","c"] — raw, every value
const picked = context.request.query.only(["tag"]);    // { tag: "c" }  — expanded, last-wins
const flat = context.request.query.all();              // { tag: "c" }  — expanded, last-wins
```

> **Important:** `get()`, `all()`, `only()`, and `except()` read the expanded view, where a repeated bare key is **last-wins** — a deliberate guard against HTTP Parameter Pollution, so a single-value field is never silently turned into an array. `getAll()` is the only accessor that preserves every occurrence. If a parameter can legitimately repeat, read it with `getAll()`; if you control the URL and want a real array, send `tag[]=a&tag[]=b` and `get("tag")` returns `["a", "b"]`. See [Input expansion](./input-expansion.md#query-strings).

### `has()` vs `filled()` vs `get()`

These are three distinct presence/value checks, and the difference matters whenever a form field can be submitted empty:

```typescript
// URL: /profile?foo=     (key present, empty value)
context.request.query.get("foo");      // ""    — empty string, NOT null
context.request.query.has("foo");      // true  — the key is present
context.request.query.filled("foo");   // false — empty value counts as unfilled

// URL: /profile          (key omitted entirely)
context.request.query.get("foo");      // null
context.request.query.has("foo");      // false
context.request.query.filled("foo");   // false
```

Use `has()` to distinguish "field submitted empty" from "field omitted" — `get(...) === null` cannot tell them apart. Note that `filled()` is purely an emptiness check, not a content check: a whitespace-only `?name=%20%20` is still `filled() === true`. If you need to reject blank-but-not-empty values, validate the content yourself with `as()`.

### Typed query input (asynchronous)

`as()` validates a single query parameter against a `v.*` field validator and returns the typed value. `tryAs()` is its `Result`-returning counterpart. Both are `async` — see [Typed coercion is async](#typed-coercion-is-async-even-on-query) for why.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { v } from "voltis/validation";

export class PostsControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        // /posts?page=5  ->  the string "5" is coerced to the number 5,
        // then validated. A missing ?page passes because the validator is optional.
        const page = await context.request.query.as("page", v.number().integer().min(1).optional());

        return context.response.json({ page: page ?? 1 });
    }
}

export const PostsController = bindController(PostsControllerDefinition);
```

`as()` throws a `ValidationException` on failure — the same 422 error the rest of the framework uses, so your existing exception handlers render it unchanged. The error map is keyed by field name, and the message pins the exact branch that failed:

```typescript
// /posts?page=0  ->  passes the type check (0 is a number) but fails .min(1):
//   ValidationException, errors.page contains "at least 1"
// /posts?page=abc  ->  fails the type check:
//   ValidationException, errors.page contains "must be a number"
await context.request.query.as("page", v.number().integer().min(1));
```

### Branching with `tryAs()`

When a validation failure is a normal outcome you want to handle inline rather than throw, reach for `tryAs()`. It returns a `Result` from `voltis/utilities` — never throws for validation failure:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { v } from "voltis/validation";

export class ReportControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        const result = await context.request.query.tryAs("limit", v.number().integer().between(1, 100));

        if (result.ok === false)
        {
            // Fall back to a sensible default instead of surfacing a 422.
            return context.response.json({ limit: 25, note: "limit was invalid; using default" });
        }

        // result.value is `number | null` — null when ?limit was absent.
        return context.response.json({ limit: result.value ?? 25 });
    }
}

export const ReportController = bindController(ReportControllerDefinition);
```

> **Note:** For an absent key, `tryAs()` resolves to `Result.ok(null)` — it collapses "absent" and "validator permits null" into a single `null` so you branch on one shape. `as()` resolves an absent optional key to `undefined` instead. Keep that asymmetry in mind when switching between the two.

---

## Body input

`request.body` returns a `BodyInputs` instance with the **same method family** as `QueryInputs` — `get`, `has`, `filled`, `only`, `except`, `all`, `as`, `tryAs`. The one structural difference: **every body method is asynchronous**, because the body is read off a stream and parsed lazily on first access.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { v } from "voltis/validation";

export class AccountControllerDefinition extends Controller
{
    public async store(context: Context): Promise<HttpResponse>
    {
        const email = await context.request.body.as("email", v.string().required().email());
        const age = await context.request.body.as("age", v.number().integer().min(18));
        const wantsNewsletter = await context.request.body.has("newsletter");

        return context.response.json({ email, age, wantsNewsletter });
    }
}

export const AccountController = bindController(AccountControllerDefinition);
```

The body stream is read exactly once and the parsed view is memoised, so calling many accessors in sequence — or mixing them with the whole-body parsers — never triggers a re-parse or a "body already consumed" error.

> **Every body read is size-capped.** Each of these accessors — and the whole-body parsers and `request.validate(...)` — enforces the route's body-size limit (`http.maxBodySize`, or the route's `.maxBodySize(...)` override) the moment the bytes materialise. An oversized body throws `PayloadTooLargeException` (a negotiated `413`) **before** any parsing or validation runs. See [Request size limits](./request-size-limits.md).

> **A mismatched `Content-Type` is a `415`; an unparseable body is a `400` — never a `500`.** Two distinct client mistakes get two distinct statuses. When the *declared media type* is not one the endpoint consumes — a `text/plain` `Content-Type` on `request.validate(...)` (which consumes JSON and the two form encodings), a non-XML type on `request.xml()`, a missing or non-form type on `request.formData()` — the framework throws `UnsupportedMediaTypeException` (HTTP `415`, code `unsupported_media_type`) **before the body is read**, carrying the offending type on its `mediaType` property: the client should fix the header. When the type was acceptable but the *content* cannot be parsed as that format — a body whose bytes are not well-formed UTF-8, malformed JSON, an empty body where a document was expected, a multipart payload whose declared boundary never appears — the accessor throws `MalformedBodyException` (HTTP `400`, code `malformed_body`): the client should fix the payload. Either way, bad input surfaces as a typed client-error response, not an untyped parse error escaping to the default `500` handler. The underlying parser error is preserved on the exception's `cause` for server-side diagnostics and never leaks into the response body. To branch on malformed JSON inline instead of letting the `400` unwind, use [`request.tryJson()`](#direct-body-access-is-always-preserved). To accept a body that is not UTF-8 at all — Latin-1, binary, a legacy client — read the raw bytes via [`request.bytes()` / `request.arrayBuffer()`](#direct-body-access-is-always-preserved) and decode them yourself; those accessors never run the strict decoder.

> **Untrusted keys are safe.** The parsed view is a pure data map with no inherited members, so a key the client never submitted always resolves to `null` — even for JavaScript built-ins like `toString`, `constructor`, or `__proto__`. `body.get(userSuppliedKey)` can never hand back an inherited function. The same holds for `request.query.*`. A body or query string holding a key that could change an object's prototype once the input is merged into another object (an own `__proto__` key, or `constructor` holding `prototype`) never reaches your code: `request.json()`, `tryJson()`, every `request.body.*` accessor, `validate()` and the expanded query readers refuse it with `400 unsafe_input_key` ([Input expansion — A key that could change a prototype](./input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key)). Only the raw readers, `text()` and `bytes()`, hand back the body as it was sent: parse what they return with [`PrototypeSafeJson.parse()`](../../utilities/prototype-safe-json.md), not `JSON.parse`.

### JSON keeps native types; form bodies are always strings

`BodyInputs` presents one uniform record view, but the value types differ by source. This is the central reason the typed `as()` accessor exists:

```typescript
// JSON body:  { "age": 25, "active": true }
await context.request.body.get("age");      // 25    (number — native JSON type)
await context.request.body.get("active");   // true  (boolean — native JSON type)

// Form body:  age=30&active=on   (application/x-www-form-urlencoded)
await context.request.body.get("age");      // "30"  (string — form values are always strings)
await context.request.body.get("active");   // "on"  (string)
```

`get()` faithfully reports each source's types without "fixing" either. Code that does arithmetic on `body.get("age")` works on JSON but breaks on a form post. **Use `body.as("age", v.number())` to get a number regardless of content type** — the coercion layer handles the difference for you.

Form bodies are also **expanded** from bracket notation: `user[name]=Ada&tags[]=x` reads back as `{ user: { name: "Ada" }, tags: ["x"] }`, with `File` parts nesting like any other leaf. The values stay strings (expansion is structural, not type coercion). See [Input expansion](./input-expansion.md) for the full body / query behaviour.

### `filled()` semantics on a body

On a parsed body, `filled()` answers "is this a meaningful submitted value?" The boundaries are deliberate and worth memorising:

| Value | `filled()` | Reasoning |
| --- | --- | --- |
| `null` | `false` | Absent / explicitly empty |
| missing key | `false` | Not submitted |
| `""` (empty string) | `false` | Blank field |
| `[]` (empty array) | `false` | No entries |
| `{}` (empty object) | **`true`** | An entity with no properties is still a value (e.g. `settings: {}` to clear settings) |
| `0` | **`true`** | A real numeric value (price tier, offset…) |
| `false` | **`true`** | An explicit opt-out is meaningful |

```typescript
// JSON body: { count: 0, active: false, tags: [], settings: {}, name: "" }
await context.request.body.filled("count");      // true  — 0 is real data
await context.request.body.filled("active");     // true  — explicit false is meaningful
await context.request.body.filled("settings");   // true  — {} is a real (empty) object
await context.request.body.filled("tags");       // false — [] means "no entries"
await context.request.body.filled("name");       // false — empty string
```

The `[]`-is-empty / `{}`-is-filled asymmetry is the surprising one: an empty array means "no items", but an empty object means "an object that happens to have no properties". A naive `!!value` truthy check would also wrongly treat `0` and `false` as empty — `filled()` does not.

### Non-object JSON bodies collapse to an empty view

`BodyInputs` is a key-addressable view, so a JSON body whose root is **not** an object — an array, a scalar, or `null` — cannot be addressed by key. Rather than throw, the accessors surface an empty view:

```typescript
// POST body:  [1, 2, 3]   (a top-level JSON array)
await context.request.body.all();          // {}    — no error, just empty
await context.request.body.get("0");       // null
await context.request.body.has("0");       // false

// Reach for the whole-body parser to read non-object roots:
const items = await context.request.json<number[]>();   // [1, 2, 3]
```

There is no exception to signal this — the empty view is silent — so if your endpoint accepts a top-level array (a bulk endpoint, say), read it with `request.json()` rather than the field accessors.

### Content-Type handling

`BodyInputs` detects the media type from the `Content-Type` header and parses accordingly:

| `Content-Type` | Treated as | View |
| --- | --- | --- |
| `application/json` | JSON | Object keys become the view |
| `application/vnd.api+json` and any `+json` suffix | JSON | Same (RFC 6839 structured suffix) |
| `application/json; charset=utf-8` | JSON | The charset parameter is recognised |
| *(missing header)* | JSON | Supports `curl --data` and ad-hoc `fetch` |
| `application/x-www-form-urlencoded` | Form | Bracket keys expanded into nested objects / arrays |
| `multipart/form-data` | Form | Expanded; `File` parts pass through as leaves |
| `text/plain` *(or any other type)* | Empty view | Raw text via `request.text()` |
| *(no body, e.g. a `GET`)* | Empty view | No parser invoked |

Defensive `if (await request.body.has(...))` checks never blow up on a `text/plain` body or a body-less `GET` — they simply see an empty view. JSON-API, HAL, and vendor media types just work, as does the ubiquitous `charset` suffix.

The empty view for an unsupported type is a deliberate part of the two-layer body design. The field accessors are the *probe* layer — `has()`, `filled()`, and `get()` must be safe to call speculatively without knowing what the client sent, so an unsupported type probes as "nothing there" rather than throwing. Enforcing a declared body contract is the job of `request.validate(...)`, `request.xml()`, and `request.formData()`, where a wrong `Content-Type` is an `UnsupportedMediaTypeException` (`415`) — see the callout above. The two layers answer different questions: "is this field there?" never errors, while "give me the body my endpoint requires" fails loud.

Need a quick boolean rather than the parsed view? `request.isJson()` returns `true` for `application/json` and any `+json` suffix — see [Content negotiation](#content-negotiation) for how it contrasts with `wantsJson()`.

### Multipart files pass through as `File`

In a `multipart/form-data` body, string parts flatten into the view (and coerce identically to form fields), while file parts appear as standard Web `File` instances:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { v } from "voltis/validation";

export class UploadControllerDefinition extends Controller
{
    public async store(context: Context): Promise<HttpResponse>
    {
        const avatar = await context.request.body.get("avatar");   // a File instance
        const count = await context.request.body.as("count", v.number());   // "42" -> 42

        if (avatar instanceof File)
        {
            return context.response.json({ filename: avatar.name, type: avatar.type, count });
        }

        return context.response.json({ count });
    }
}

export const UploadController = bindController(UploadControllerDefinition);
```

Files and string fields coexist in one body view — the accessor hands you the raw `File` object (with `.name`, `.type`, `.arrayBuffer()`, etc.) and string fields in the same request coerce as normal.

---

## Route parameters

Route parameters — the `:id` segments matched by the router — have **three coexisting access patterns**. They are additive: using one never disturbs the others.

> Values are **URL-decoded** before you read them, so `request.params` / `request.param()` give you the logical value (`"José"`, not `"Jos%C3%A9"`). Dangerous input is rejected with a `400` before your handler runs: malformed percent-encoding (`MalformedRouteParameterException`), and encoded path separators (`%2F`/`%5C`) or control characters (`UnsafeRouteParameterException`) — the latter is the secure default, with `.allowEncodedSlashes()` to opt a route into encoded slashes. See [Routing — Parameter Values Are URL-Decoded](../routing.md#parameter-values-are-url-decoded).

### Three ways to access route params

```typescript
// Property access — typed via path inference, preserved
const { id, book } = context.request.params;             // both string
const bookId = context.request.params.book;              // string

// Single raw lookup — preserved
const idStr = context.request.param("id");               // string | null

// Typed coercion — new
const id = await context.request.paramAs("id", v.number().integer());  // number
```

These three patterns work simultaneously and independently. Calling `paramAs()` does **not** mutate `request.params` or affect `request.param()` — both still return the raw string `"42"` afterwards.

> **Why `paramAs` lives on `HttpRequest`, not on a `params` accessor:** `request.params` is deliberately a plain typed object so the `const { id } = request.params` destructure keeps working. Wrapping it in a class would break that pattern, so the typed coercion method sits directly on the request alongside it.

### When to use each

- **`request.params.id` (property access)** — the common case. You want a route segment as a string and the typed destructure reads cleanly.
- **`request.param("id")` (single raw lookup)** — when absence is expected and you want to branch on `null` without a validator.
- **`request.paramAs("id", v.number())` (typed coercion)** — when you want a validated, typed value without hand-rolling the parse-and-error-handle dance. It supports the same validator vocabulary, coercion rules, optional/required handling, and `ValidationException` shape as `query.as` and `body.as`:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { v } from "voltis/validation";

// Route: /books/:id
export class BookControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        // "42" -> 42, validated as a positive integer.
        // A non-numeric :id throws ValidationException (rendered as 422).
        const id = await context.request.paramAs("id", v.number().integer().positive());

        return context.response.json({ id });
    }
}

export const BookController = bindController(BookControllerDefinition);
```

`tryParamAs()` is the `Result`-returning counterpart, mirroring `query.tryAs` exactly — `Result.ok(value)`, `Result.ok(null)` for an absent param the validator permits, or `Result.error(ValidationException)` on failure.

---

## Typed coercion is async (even on query)

The typed-coercion methods are **always asynchronous**, even `query.as()`, despite `query.get()` being synchronous. This is intentional and honest, not an accident:

```typescript
const q = context.request.query.get("q");                       // sync — returns the string
const page = await context.request.query.as("page", v.number()); // async — must be awaited
```

The reason: `as()`, `tryAs()`, and `paramAs()` run the value through a validator pipeline, and `v.*` field validators support **async validation rules**. Pretending the call is synchronous would either lock typed coercion out of half the validation vocabulary or silently block under the hood. Async is the honest contract.

The practical rule:

- **`QueryInputs` raw accessors** (`get`, `getAll`, `has`, `filled`, `only`, `except`, `all`) — **synchronous**.
- **All `BodyInputs` accessors** — **asynchronous** (the body must be parsed first).
- **All typed coercion** (`as`, `tryAs`, `paramAs`, `tryParamAs`) — **asynchronous**, on every source.

> **Important:** Forgetting to `await` `query.as()` yields a `Promise`, not the value — a subtle bug precisely because the sibling `query.get()` needs no `await`. When in doubt: if the method name is `as` / `tryAs` / `paramAs` / `tryParamAs`, or you touched `request.body`, you must `await`.

---

## String coercion

Coercion is documented behaviour, not silent magic. Query strings and form-encoded bodies are untyped — `?page=5` arrives as the **string** `"5"` — so the typed accessors run a small, narrow pre-pass before validation. The contract is deliberately conservative:

- **Only `v.number()` and `v.boolean()` are coerced.** Every other validator type — `v.string()`, `v.enum([...])`, `v.instant()` and the other temporal fields — accepts strings natively and receives its value untouched.
- **The validator type is the single lever.** `?id=5` typed as `v.string()` stays the string `"5"`; typed as `v.number()` becomes `5`. `"true"` against `v.string()` stays `"true"`.
- **JSON values pass through with native types.** A non-string value (a JSON number, boolean, `File`, etc.) is never coerced — which is why `body.as()` works the same for JSON and form bodies without branching on Content-Type.
- **Coercion never silently fixes invalid input.** When a string cannot be coerced cleanly, the raw string is handed to the validator so its own type check fires with the real, field-specific error message.

```typescript
await context.request.query.as("id", v.string());   // ?id=5    -> "5"   (string, untouched)
await context.request.query.as("id", v.number());   // ?id=5    -> 5     (coerced)
await context.request.query.as("on", v.boolean());  // ?on=on   -> true  (coerced)
```

### Numbers

Numeric coercion guards against JavaScript's `Number("") === 0` footgun: **empty and whitespace-only strings are rejected, never coerced to `0`.**

```typescript
// ?page=        -> ValidationException ("must be a number"), NOT 0
// ?page=%20%20  -> ValidationException ("must be a number"), NOT 0
await context.request.query.as("page", v.number());
```

Without this guard, a permissive `v.number()` with no `.min()` would silently accept an empty `?page=` as `0` and corrupt your pagination logic with no error. Other behaviours:

```typescript
// " 5 "   -> 5      (surrounding whitespace is tolerated; only trimmed-empty is rejected)
// "5abc"  -> stays "5abc" -> ValidationException (strict Number(), not parseInt — no truncation)
// "1e3"   -> 1000   (Number() semantics)
// "9007199254740993" -> 9007199254740992 (Number() rounds past 2^53; .integer() refuses it)
// "abc"   -> stays "abc"  -> ValidationException
```

Partial-numeric garbage like `"5abc"` is rejected outright rather than silently truncated to `5` — you never receive a half-parsed value.

### Booleans

Boolean coercion uses a **closed, case-insensitive token set** — there is no truthy fallback:

- **Truthy:** `true`, `1`, `yes`, `on`
- **Falsy:** `false`, `0`, `no`, `off`

`1`/`0` and `on`/`off` specifically support the HTML checkbox convention. Surrounding whitespace is trimmed before matching, so wire-level padding is tolerated exactly as it is for numbers. Anything outside the token set fails validation loudly:

```typescript
await context.request.body.as("active", v.boolean());   // "on" -> true,  "off" -> false
// "  true  "                   -> true   (padding trimmed, like " 5 " for numbers)
// "maybe", "2", "enabled", "y" -> ValidationException ("must be a boolean")
```

A typo or an unexpected token fails rather than being silently treated as `true`. Trimming only forgives whitespace **around** a real token — it never invents one, so a whitespace-only value is still rejected. The token set is fixed: `y`/`n` and `enabled` will **not** coerce.

---

## Validating the whole payload

When you want to validate an entire request body against a reusable schema — rather than pulling fields one at a time — use a Form Request and `request.validate()`:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { CreateEventRequest } from "@modules/Calendar/Interface/Requests/CreateEventRequest";

export class CalendarControllerDefinition extends Controller
{
    public async store(context: Context): Promise<HttpResponse>
    {
        // Runs the full schema; throws ValidationException (rendered as 422) on failure.
        const data = await context.request.validate(CreateEventRequest);

        return context.response.json(data);
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

The payload `request.validate()` returns holds only the fields the schema declares; any other key the client sent stays readable through `request.body` and `request.json()`, unchecked. See [Keys the schema does not declare](../../validation/schemas-and-fields.md#keys-the-schema-does-not-declare).

`request.validate(RequestClass)` is the **whole-payload** path; `body.as()` / `query.as()` / `paramAs()` are the **field-level** path. Use the Form Request when an endpoint has a real input contract worth naming and reusing; reach for the field accessors for one-off reads, route params, and query flags. It consumes JSON **and form** bodies — form wire strings are coerced against the schema (an HTML form's `age=30` validates against `v.number()`), while any other `Content-Type` is a `415`. See [Form Requests](../../validation/form-requests.md) for the full class-based pattern and [Validating HTML form posts](../../validation/form-requests.md#validating-html-form-posts) for the form-coercion rules.

---

## Direct body access is always preserved

The typed accessors are a convenience layer, never a replacement. Every underlying value remains directly reachable on the request — the raw bytes / text / form accessors return the body untransformed (and mutable), while the parsed whole-body `json()` and `xml()` return **deep-frozen, immutable** read-models:

| Accessor | Returns | Notes |
| --- | --- | --- |
| `request.url.searchParams` | `URLSearchParams` | The exact object `request.query` wraps; use `.getAll()` for raw repeated-key access |
| `request.json<JsonType>()` | `Promise<JsonType>` | Whole-body JSON parse; returns a **deep-frozen, immutable** value (`structuredClone(...)` for a mutable copy); throws `MalformedBodyException` (`400`) for an empty or unparseable body |
| `request.tryJson<JsonType>()` | `Promise<Result<JsonType, MalformedBodyException>>` | `Result`-returning counterpart to `json()` for inline branching (see [Result](../../utilities/result.md)) |
| `request.xml<XmlType>()` | `Promise<XmlType>` | Whole-body XML parse through the hardened XML engine (see [XML](./xml.md)); returns a **deep-frozen, immutable** value |
| `request.text()` | `Promise<string>` | Whole-body text read |
| `request.formData()` | `Promise<FormData>` | Whole-body form parse |
| `request.bytes()` | `Promise<Uint8Array>` | Whole-body bytes |
| `request.arrayBuffer()` | `Promise<ArrayBuffer>` | Whole-body buffer |
| `request.rawBody()` | `Promise<Uint8Array>` | Raw body bytes (delegates to `bytes()`) |
| `request.bodyStream()` | `RequestBodyStream` | **Streamed** chunk-by-chunk body reading — the one-shot alternative to every buffered accessor above; see [Request body streaming](./request-body-streaming.md) |
| `request.headers` | `Headers` | The raw WHATWG `Headers` object |
| `request.header(name)` | `string \| null` | Single header value |
| `request.hasHeader(name)` | `boolean` | Header presence |
| `request.tryDateHeader(name)` | `Result<Instant \| null, InvalidHttpDateError>` | **Synchronous** HTTP-date header parser |
| `request.hasBody` | `boolean` | Whether the request carries a body |

```typescript
// Raw repeated-key access — bypasses the QueryInputs first/last-wins choice entirely:
const tags = context.request.url.searchParams.getAll("tag");   // ["a", "b", "c"]

// The whole-body parser shares the body cache with the field accessors, in EITHER order:
const body = await context.request.json();           // reads the stream once
const name = await context.request.body.get("name"); // no re-parse, no "body already consumed"
```

`request.json()` deliberately enforces **no Content-Type contract**: calling it is your assertion that the body is JSON, which keeps it working for clients that send JSON under `text/plain` and friends (a common webhook quirk). The type-aware layers — `request.validate(...)` and `request.body.*` — are the ones that honour the declared Content-Type. What `json()` does share with them is the typed failure contract: an empty or unparseable body throws `MalformedBodyException` (`400`).

When malformed input is a branch you expect rather than an error to unwind, `tryJson()` returns a [`Result`](../../utilities/result.md) instead of throwing:

```typescript
// A bulk endpoint that accepts a JSON array but degrades gracefully:
const result = await context.request.tryJson<number[]>();

if (result.isError())
{
    // result.error is the same MalformedBodyException json() would have thrown —
    // rethrow it with result.unwrap(), or branch:
    return context.response.json({ error: "Send a JSON array of ids." }, HttpStatus.BAD_REQUEST);
}

return context.response.json({ count: result.value.length });
```

Only the malformed-body failure is captured into the `Result` — the body-size cap's `PayloadTooLargeException` (`413`) always keeps unwinding to the exception pipeline, so a `tryJson()` branch can never accidentally swallow the framework's security limits.

The shared body cache means the stream is read exactly once per request: `request.json()`, `request.text()`, and the `request.body.*` accessors all draw from the same parsed result, so you can freely mix the whole-body parser and field-level accessors across middleware and controllers.

The memoised accessor instances are stable too — `request.query === request.query` and `request.body === request.body` return the same object on repeat access, so caching a reference is safe. `request.body` is a `BodyInputs` even on a body-less `GET` (resolving to an empty view), so channel-agnostic middleware can inspect it unconditionally.

---

## Streaming the body instead of buffering it

Every accessor above **buffers**: the body is drained into memory once and served from that copy. For large or incremental payloads — uploads, hashing, relaying — `request.bodyStream()` reads the body **chunk by chunk as it arrives**, with per-chunk size-cap enforcement and nothing held in memory beyond the chunk in flight:

```typescript
for await (const chunk of context.request.bodyStream()) {
    hasher.update(chunk);
}
```

A request body arrives over the socket exactly once, so a request is consumed in exactly **one mode**: after any buffered read, `bodyStream()` throws `RequestBodyAlreadyBufferedError`; after `bodyStream()`, every buffered accessor (the `request.body.*` views and `validate(...)` included) throws `RequestBodyAlreadyStreamedError`. The full contract — the one-shot rules, size limits, disconnect behaviour, and text decoding — lives in [Request body streaming](./request-body-streaming.md).

---

## The request method

Predicates for branching on the HTTP verb, plus `isMethod()` for an explicit comparison against the `HttpMethod` enum:

| Method | Returns | Answers |
| --- | --- | --- |
| `request.method` | `HttpMethod` | The verb the request is handled as (`"GET"`, `"POST"`, …): the one that was sent, unless [a form named another](#a-form-naming-another-method) |
| `request.sentMethod` | `HttpMethod` | The verb the client sent |
| `request.isGet()` / `isHead()` / `isPost()` | `boolean` | Is this a GET / HEAD / POST request? |
| `request.isPut()` / `isPatch()` / `isDelete()` | `boolean` | Is this a PUT / PATCH / DELETE request? |
| `request.isOptions()` | `boolean` | Is this an OPTIONS request? |
| `request.isMethod(method)` | `boolean` | Does the verb equal this `HttpMethod`? |

```typescript
if (context.request.isDelete())
{
    return context.response.noContent();
}

// Or compare explicitly against the HttpMethod enum:
context.request.isMethod(HttpMethod.PATCH);
```

`TRACE` and `CONNECT` have no dedicated predicate — they are transport-level verbs an application handler never branches on. Use `request.isMethod(HttpMethod.TRACE)` in the rare case you need one.

### A form naming another method

An HTML form can send only `GET` and `POST`. With `allowMethodSpoofing: true` in `config/http.ts`, a form reaches a `PUT`, `PATCH` or `DELETE` route by posting to a URL that names the method in its query string:

```html
<form method="post" action="/articles/1?_method=PUT">
```

The request is then handled as a `PUT`: routing matches the `PUT` route, and `request.method` and every predicate above read `PUT`. `request.sentMethod` is still `POST`.

- **Only a real `POST` is changed, only to `PUT`, `PATCH` or `DELETE`, and only from the query string**, never the body. A `GET` is never changed, so following a link cannot run a route that changes something. A `_method` given twice is ignored.
- **The setting is off by default** and is the same in every environment. Leave it off in an app with no server-rendered forms, and turn it on only when every route a form reaches with it is in the web group, whose [CSRF middleware](../../session/security.md#csrf) refuses a form another site posts. A route outside that group has no such check: a form on another site can post to it without the browser asking first, and with this on it reaches that route's `PUT`, `PATCH` and `DELETE` too.
- **Decide what a request may do from `method`.** [CORS](./cors.md#preflight-requests) does: the allowed methods are judged against the method the request is handled as.
- **Read `sentMethod` for what the client does next, or for a record of what arrived.** [`back()`](../redirects.md#a-request-sent-back-to-its-own-url) reads it to know whether a browser repeats the request after a redirect, and the [request log](../../logging/request-logging.md#what-gets-logged) records it beside `method` when the two differ.

A worked form that updates and deletes a record, with the CSRF field and the method in its `action`, is on [Views — Forms](../../views/forms.md#a-form-that-updates-or-deletes).

---

## Content negotiation

The request also reads the client's `Accept` header, so a handler can decide which representation to return. The headline accessors:

| Method | Returns | Answers |
| --- | --- | --- |
| `request.wantsJson()` | `boolean` | "JSON or HTML?" — the single decision method |
| `request.accepts(type)` | `boolean` | "Will the client take this media type?" |
| `request.prefers(offered)` | `string \| null` | "Of the types I can produce, which does the client prefer?" |
| `request.wantsHtml()` | `boolean` | "Is this a browser asking for a page?" — `text/html` named in `Accept`, and JSON not wanted |
| `request.acceptsJson()` / `acceptsHtml()` / `acceptsXml()` | `boolean` | Family predicates for the common types |
| `request.isXmlHttpRequest()` | `boolean` | Whether this is a scripted `XMLHttpRequest` / `fetch` call |
| `request.acceptHeader()` | `AcceptHeader` | The parsed `Accept` engine (quality factors, ordering) |
| `request.isJson()` | `boolean` | Is the request **body** a JSON `Content-Type`? (reads `Content-Type`, **not** `Accept`) |

```typescript
if (context.request.wantsJson())
{
    return context.response.json(payload);
}

return context.response.html(renderPage(payload));
```

> **`isJson()` vs `wantsJson()`** — `request.isJson()` inspects the request's own `Content-Type` (what the client *sent*); `wantsJson()` / `acceptsJson()` read `Accept` (what the client wants *back*). Branch on `isJson()` for the body you received, and `wantsJson()` for the representation you return.

This is the quick tour — the full toolkit, including the declarative `context.respondTo({...})` responder and route-level `.produces(...)` gating, lives in [Content Negotiation](./content-negotiation.md).

---

## The URL, client IP, and scheme

`request.url` is a feature-rich, proxy-aware view of the request URL — host, scheme, port, path segments, and pattern matching — with the native `URL` always reachable via `request.url.native`:

```typescript
context.request.url.host;              // "api.example.com"
context.request.url.isSecure();        // true
context.request.url.segments();        // ["v1", "orders", "42"]
context.request.url.is("v1/orders/*"); // true
```

The originating client IP and the effective scheme / host are resolved with awareness of trusted reverse proxies and load balancers:

```typescript
context.request.clientIp();     // the real client, even behind a proxy
context.request.rawIp;          // the raw socket peer
context.request.scheme();       // "https" when TLS was terminated upstream
context.request.host();         // the effective public host
context.request.trustedHost();  // the host, GUARANTEED allowlist-validated (for absolute URLs)
```

Each has its own page: [The request URL](./url.md) for the full URL surface, [Trusted proxies and forwarded headers](./trusted-proxies.md) for `clientIp()` and the `X-Forwarded-*` trust model, and [Trusted hosts](./trusted-hosts.md) for the host firewall and `trustedHost()`.

---

## The request's id

The server gives every request an id, a random UUID, read as `request.id` or `context.requestId`:

```typescript
context.request.id;   // "5466fd4a-b6ff-4693-9c9d-d9c199eaecbb", or null when ids are off
context.requestId;    // the same value
```

It is how a response a visitor reports is matched to what the server logged:

- **The response carries it** as the `X-Request-Id` header, on every response the application answers: a success, a redirect, a `304`, a public file, and every error.
- **An error response shows it.** The JSON error body carries it as `requestId`, the built-in HTML error page prints it under the message, and an error view of your own is given it as `requestId` ([Your own error pages](../exception-handling.md#your-own-error-pages)).
- **Every log record carries it** as `requestId`, for whatever is logged while the request is handled, an unhandled exception included ([Processors](../../logging/processors.md#requestidprocessor)). The [request log](../../logging/request-logging.md) names it too.

The id is the server's own. An `X-Request-Id` header a client or a proxy sends is not read. A response your own code gave an `X-Request-Id` header keeps that value.

A response a shared cache or a CDN serves again carries the `X-Request-Id` of the request that filled the cache, not of the request it is answering, so an id read from such a response leads to the first request's records.

Two responses carry no id, because the server answers them before a request is handed to the application: the `503` a server that is shutting down gives a new request, and the bare `500` for a request it could not read.

### Request id settings

The `requestId` block of `config/http.ts` decides whether a request has an id and where clients are shown it. The whole block is optional, and every setting in it is on by default:

```typescript
// config/http.ts
requestId: {
    enabled: true,          // give every request an id
    responseHeader: true,   // send it as the X-Request-Id response header
    errorResponses: true,   // show it on HTML error pages and in JSON error bodies
},
```

| Setting | Off means |
| --- | --- |
| `enabled` | No request has an id: `request.id` is `null`, nothing is sent or shown, and no log record of a request carries one. For an application where something in front of it already identifies each request. |
| `responseHeader` | No `X-Request-Id` header is sent. The request still has its id, for error responses and the logs. |
| `errorResponses` | The JSON error body has no `requestId`, and an error view is given `null`. The header and the logs still carry the id. |

A value that is not `true` or `false`, and a key the block does not have, fail the boot with `InvalidRequestIdConfigError`.

Whether **log records** carry the id is the logger's own setting, `processors.requestId` in `config/logging.ts`, because that setting also writes a queue job's id on the job's records. The two depend on each other: an id shown to a client is only useful if the logs carry it. So the boot warns, on the `Server` channel, when `responseHeader` or `errorResponses` is on while `processors.requestId` is off.

---

## The client-disconnect signal

`request.signal` is an `AbortSignal` that fires when the client is gone — pass it anywhere an `AbortSignal` is accepted, so an abandoned request stops its upstream work instead of running to completion for nobody:

```typescript
const upstream = await fetch(searchUrl, { signal: context.request.signal });
```

It never fires on normal completion. Two SSE companions live alongside it: `request.lastEventId()` returns the `Last-Event-ID` header an `EventSource` sends when reconnecting (or `null` on a fresh connect). The signal's disconnect sources, fidelity tiers, and the streaming lifecycle it belongs to are covered in [Response streaming](./streaming.md#the-client-disconnect-signal); the reconnect flow in [Server-sent events](./server-sent-events.md#event-ids-and-reconnection).

---

## Related

- [Immutable request input](./immutable-input.md) — the stance behind these accessors: input is a read-only, frozen record; normalise it with input transforms and carry computed data in the `context` state map.
- [The request URL](./url.md) — `request.url`'s proxy-aware host / scheme / port / segments / `is(...)` / full-URL surface, and the native escape hatch.
- [Trusted proxies and forwarded headers](./trusted-proxies.md) — `request.clientIp()` and the `X-Forwarded-*` trust model for apps behind a proxy or load balancer.
- [Trusted hosts](./trusted-hosts.md) — the host-allowlist firewall and `request.trustedHost()` for building safe absolute URLs.
- [Request size limits](./request-size-limits.md) — the body-size cap every body accessor on this page enforces: `http.maxBodySize`, per-route `.maxBodySize(...)`, and the `413` contract.
- [Request body streaming](./request-body-streaming.md) — `request.bodyStream()`: chunk-by-chunk reading, the one-shot consumption contract, per-chunk size caps, and disconnect behaviour.
- [Input expansion](./input-expansion.md) — how bracket-notation keys (`user[name]`, `tags[]`) become nested objects / arrays on `request.body.*` and `request.query.*`, the expanded-vs-raw accessor split, and the `400` a too-complex payload earns.
- [Input transforms](./input-transforms.md) — why `request.body.*` and `request.json()` return normalised values (trimmed strings, empty-string → null) while `request.formData()` and `request.bytes()` return the raw body.
- [Paginating requests](../../pagination/paginating-requests.md) — `paginate(context.request)`: the page parameters read from `request.query` with `filled()` and the typed coercion above, the `422` a bad size or page earns, and the links written from `request.url`.
- [Context](./context.md) — how `request` reaches your handler, plus the per-request state map for sharing data across middleware.
- [Redirects — A request sent back to its own URL](../redirects.md#a-request-sent-back-to-its-own-url) — the rule that reads `request.sentMethod` to know whether a browser repeats a request after a redirect.
- [Request logging](../../logging/request-logging.md) — the request log, whose record names `request.id`, and how to leave paths out of it.
- [Response streaming](./streaming.md) — `request.signal`'s disconnect sources and fidelity tiers, and the streamed responses it protects.
- [Server-sent events](./server-sent-events.md) — `request.lastEventId()` and the `EventSource` reconnect flow it powers.
- [Content Negotiation](./content-negotiation.md) — `accepts` / `prefers` / `wantsJson`, the `respondTo` responder, and `.produces(...)` route gating.
- [XML requests and responses](./xml.md) — `request.xml()` and `response.xml()`, and the hardened XML engine's security posture.
- [Headers](./headers.md) — reading date headers via `request.tryDateHeader`, the bearer token via `request.bearerToken()`, and the response-side header API.
- [Cookies](./cookies.md) — `request.cookie(...)` / `request.signedCookie(...)` and the cookie inspection accessors, the read side of the secure-by-default cookie subsystem.
- [CORS](./cors.md) — how cross-origin headers are applied to the response on the way out.
- [Form Requests](../../validation/form-requests.md) — the class-based whole-payload validation path behind `request.validate()`, and the full `v.*` validator vocabulary.
- [Routing](../routing.md) — how route parameters (`:id`) are defined and matched before they reach `request.params`.
- [Result](../../utilities/result.md) — the return type of `tryAs` / `tryParamAs` / `tryDateHeader`, including `.unwrap()` to bridge back to the throwing path.

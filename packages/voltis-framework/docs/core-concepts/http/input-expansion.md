# Input expansion

HTML forms and REST query strings encode nested and repeated data with **bracket notation** — `user[name]`, `address[city]`, `tags[]`, `items[0][sku]`, `?filter[status]=active`. Voltis expands these into the nested objects and arrays they describe, automatically, on both the request body and the query string:

```typescript
// POST  user[name]=Ada&user[age]=30&tags[]=x&tags[]=y   (application/x-www-form-urlencoded)
await context.request.body.all();
// { user: { name: 'Ada', age: '30' }, tags: ['x', 'y'] }

// GET   /search?filter[status]=active&sort[]=name&sort[]=date
context.request.query.all();
// { filter: { status: 'active' }, sort: ['name', 'date'] }
```

Expansion is **always on** and needs no opt-in: the nested shape is simply what `request.body.*` and `request.query.*` return. It is **structural only** — values stay exactly as they arrived on the wire (form and query values are always strings); turning a string into a number or boolean is the validation layer's job, not this one (see [Values stay strings](#values-stay-strings)).

The engine doing the work is the [`BracketKeyExpander`](../../utilities/bracket-key-expander.md) primitive — the full grammar (indices, conflicts, the canonical-index rule, malformed keys) lives on that page. This page is the HTTP-facing half: what the request accessors return, the config that bounds it, and the `400` a too-complex payload earns.

---

## Form bodies

For an `application/x-www-form-urlencoded` or `multipart/form-data` body, the bracket keys are expanded into the body view. `request.body.get(...)` / `.all()` / `.only([...])` / `.except([...])` all read that nested structure:

```typescript
// POST  user[name]=Ada&user[age]=30&roles[]=admin&roles[]=editor
await context.request.body.get('user');         // { name: 'Ada', age: '30' }
await context.request.body.get('roles');         // ['admin', 'editor']
await context.request.body.all();                // { user: { name: 'Ada', age: '30' }, roles: ['admin', 'editor'] }
```

The expanded keys are the *only* keys — the literal bracket key is consumed by expansion, so reading it back returns `null`:

```typescript
await context.request.body.get('user[name]');   // null — there is no flat "user[name]" key
await context.request.body.get('user');          // { name: 'Ada' }  — read the parent, then the field
```

**Multipart files nest like any other value.** A `File` part is an opaque leaf, so it slots into the structure untouched:

```typescript
// multipart body with parts:  profile[name]=Ada  and  profile[avatar]=<file>
const profile = await context.request.body.get('profile');   // { name: 'Ada', avatar: File }
```

**Input transforms run *after* expansion**, over the nested view. A whitespace-padded leaf deep in the structure is trimmed exactly as a top-level one is, because [`TrimStrings` / `ConvertEmptyStringsToNull`](./input-transforms.md) walk the expanded tree:

```typescript
// POST  user[name]=%20%20Ada%20%20&user[nickname]=
await context.request.body.get('user');          // { name: 'Ada', nickname: null }
```

> The raw, unexpanded form is always reachable: `request.formData()` returns the native `FormData` with its flat `string | File` entries (`form.get('user[name]')` → `'Ada'`), exactly as sent. `request.body.*` is the convenience layer on top, not a wall in front.

---

## Query strings

The query string expands the same way, but `QueryInputs` makes a deliberate split between the **expanded view** and the **raw flat params** — and which accessor you reach for decides which you get:

| Accessor family | Reads | For `?filter[status]=active&tag=a&tag=b` |
| --- | --- | --- |
| `get` · `all` · `only` · `except` | the **expanded** view | `get('filter')` → `{ status: 'active' }`; `get('tag')` → `'b'` (last-wins) |
| `getAll` · `has` · `filled` · `as` · `tryAs` | the **raw flat** params | `getAll('tag')` → `['a', 'b']`; `has('filter[status]')` → `true` |

```typescript
// GET  /search?filter[status]=active&filter[tags][]=ts&filter[tags][]=bun
context.request.query.get('filter');             // { status: 'active', tags: ['ts', 'bun'] }
context.request.query.all();                      // { filter: { status: 'active', tags: ['ts', 'bun'] } }

// The raw accessors still see the flat wire keys, unaffected by expansion:
context.request.query.getAll('filter[tags][]');  // ['ts', 'bun']   — every raw occurrence
context.request.query.has('filter[status]');     // true            — the literal key is present
context.request.query.get('filter[status]');     // null            — but it is not in the expanded view
```

The practical rule mirrors the body: read the **parent** through `get` / `all` and walk into the structure, or drop to the **raw flat** accessors (`getAll`, or `request.url.searchParams`) when you want the literal key or every occurrence of a repeated one.

### `QueryValue` — the expanded type

Because every query leaf is a string, the expanded view has a precise recursive type, exported from `voltis/http`:

```typescript
import type { QueryValue } from 'voltis/http';
// type QueryValue = string | readonly QueryValue[] | { readonly [key: string]: QueryValue };
```

`query.get(name)` returns `QueryValue | null`, and `all()` / `only()` / `except()` return `Readonly<Record<string, QueryValue>>`. A flat `?page=2` still hands you a string at runtime; narrow it with a `typeof` check, or reach for the typed `query.as('page', v.number())` when you want a validated number. Raw `request.url.searchParams` remains the escape hatch for a bare `string | null`.

> **Repeated bare keys are last-wins in the expanded view.** `?tag=a&tag=b` makes `query.get('tag')` return `'b'` — arrays are opt-in via explicit `tag[]=a&tag[]=b`, never implicit from duplicates (the HTTP Parameter Pollution guard). When a key can legitimately repeat without brackets, read it with `getAll('tag')`, which preserves every value.

---

## Configuration

Expansion is bounded by two denial-of-service limits under an **optional** `bracketExpansion` block in `config/http.ts`. Omit the block (or any key) and secure defaults apply — there is nothing you must add to get safe behaviour:

```typescript
// config/http.ts
import { ByteSize } from 'voltis/utilities';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    maxBodySize: ByteSize.mebibytes(16),

    // Optional. Shown with the defaults — delete the block entirely and these same
    // values apply. Expansion itself is always on; this only bounds it.
    bracketExpansion: {
        maxDepth: 16,     // max path segments in one key:  a[b][c] = 3
        maxFields: 1000,  // max input entries (fields) in one payload
    },
};
```

| Limit | Default | Bounds |
| --- | --- | --- |
| `maxDepth` | `16` | How deep a single key may nest (`a[b][c]…`), in path segments |
| `maxFields` | `1000` | How many fields one body or query string may carry |

These are tuning settings, not deploy-time toggles, so there is **no env var** — set the numbers directly. The same configured limits apply to both the body and the query surface (the framework wires one expander into both).

---

## When a payload is too complex: `400 malformed_input`

A body or query string that breaches `maxDepth` or `maxFields` is rejected with **`400 Bad Request`** and the code `malformed_input` — the parse never completes, and the handler never runs:

```json
{ "code": "malformed_input", "message": "400 The request body could not be expanded: Input key \"a[b][c][d]\" nests 4 levels deep, exceeding the maximum of 3." }
```

The message names the **surface** — "The request **body** could not be expanded" or "The request **query** could not be expanded" — so an over-complex query and an over-complex body are distinguishable in logs. The underlying `KeyExpansionError` is preserved on the exception's `cause` for diagnostics and never leaks into the response body.

This is distinct from `MalformedBodyException` (`400`, code `malformed_body`), which fires when a body cannot be *parsed* at all (bad UTF-8, broken JSON): here the body parsed fine, but its *shape* exceeded a structural guard. A refusal by one of these limits is an `InputLimitExceededException`, a `MalformedInputException` that names the setting and its value (`limitSetting`, `limit`). The default handler records it at debug level, with the setting and its value, so a request refused by a limit set too low can be found. A `MalformedInputException` your own code throws is not recorded, and neither is `malformed_body`, like every other 4xx.

A JSON body is never bracket-expanded, so these limits do not apply to it. It has limits of its own, `http.jsonBody`, which answer with the same `400 malformed_input`: see [The shape of a JSON body](./request-size-limits.md#the-shape-of-a-json-body).

The exception class is `MalformedInputException`, exported from `voltis/http`. Map it to a custom handler if you want bespoke rendering or want to treat a too-complex payload as an abuse signal:

```typescript
// bootstrap/HttpKernel.ts (excerpt) — Illustrative: assumes your own handler class.
import { MalformedInputException } from 'voltis/http';

// in the kernel's exceptionHandlers list:
{ exceptions: [MalformedInputException], handler: ExpansionAbuseHandler }
```

---

## A key that could change a prototype: `400 unsafe_input_key`

A body or query string holding a key that could change an object's prototype is refused with **`400 Bad Request`** and the code `unsafe_input_key`. No input transform, handler or validation sees it:

```text
POST /items     title=Launch&metadata[__proto__][isAdmin]=1
GET  /search?filter[constructor][prototype][isAdmin]=1
```

```json
{ "code": "unsafe_input_key", "message": "400 The request body has a \"__proto__\" key, which is not accepted." }
```

The shapes refused are the ones [`PrototypeSafeJson`](../../utilities/prototype-safe-json.md) refuses: an own `__proto__` key anywhere in the input, and a `constructor` key whose value is an object holding a `prototype` key. A field named `constructor` or `prototype` on its own is ordinary data and is accepted.

Reading such a key does no harm. The harm comes later, when code copies the input into an ordinary object with `Object.assign()` or a deep merge: that object's prototype is replaced, and a deep merge can reach `Object.prototype` itself, which every ordinary object in the process inherits from. Expansion never reaches a prototype, but it keeps the key as an own key, so the request is refused as its expanded view is built:

- **Every `request.body.*` accessor, and `request.validate()`,** refuses a form body (urlencoded or multipart) holding one. A JSON body is refused the same way, as it is parsed ([Request — Body input](./request.md#body-input)).
- **`get()`, `all()`, `only()` and `except()` on `request.query`** refuse a query string holding one. `getAll()`, `has()`, `filled()`, `as()` and `tryAs()` read the raw parameters, which are strings rather than objects, so they stay open.

The message names the key and whether it was in the body or the query string. Where in the input the key sat is kept in the exception's own message, for your log and your handlers, and is not sent. The exception class is `UnsafeInputKeyException`, exported from `voltis/http`, with `keyName` and `surface` (`RequestInputSurface.Body` or `RequestInputSurface.Query`). It is not a `MalformedBodyException`, so `request.tryJson()` lets it unwind rather than handing it to your handler as a `Result`.

---

## Boot validation

The limits are validated at boot, before the server accepts traffic — a typo fails loudly rather than silently weakening input parsing on the first request:

| Problem | Error at boot |
| --- | --- |
| `bracketExpansion.maxDepth` / `maxFields` present but not a positive whole number (zero, negative, fractional, `NaN`, a string) | `InvalidExpansionLimitError` |

An absent key is not an error — it falls back to the engine's secure default. Only a *present but malformed* value stops the boot, with a message naming the offending key (`http.bracketExpansion.maxDepth`) and the value it received.

---

## Values stay strings

Expansion rebuilds **structure**; it never changes **types**. A form or query value arrives as a string and stays a string — `tags[]=1&tags[]=2` expands to `['1', '2']`, not `[1, 2]`:

```typescript
// POST  count=42&active=on
await context.request.body.get('count');         // "42"  — string, untouched
await context.request.body.as('count', v.number());   // 42    — coerced by the validator
```

This is deliberate. Blanket parse-time coercion is lossy without a schema to declare intent — a `"01234"` postcode must not become `1234`, and `"0"` / `"false"` are ambiguous. Typing is therefore a **validation-layer, schema-declared** concern: `body.as(...)` / `query.as(...)` coerce per field, and `request.validate(...)` coerces a whole form body against its Form Request schema — in both cases exactly the fields whose `v.*` validator declares a number or boolean, leaving the rest string-faithful. See [Request → String coercion](./request.md#string-coercion).

---

## Caveats and current limits

- **`request.validate(...)` understands expanded form bodies.** Whole-payload validation accepts both form encodings: expansion supplies the nested *structure*, and schema-guided coercion turns the all-strings wire values into the schema's number / boolean types (non-fixing — an unparseable string still produces the field's real error). See [Form Requests → Validating HTML form posts](../../validation/form-requests.md#validating-html-form-posts).
- **No parse-time type coercion** — covered above; types come from the validation layer.
- **Arrays are opt-in and indices are canonical.** A bare duplicate key is never arrayed (use `[]`), and a leading-zero index like `a[01]` is treated as a named object key, not index `1` — the full rules are on the [`BracketKeyExpander`](../../utilities/bracket-key-expander.md#grammar-and-semantics) page.
- **The raw, flat input is always available** — `request.formData()` and `request.url.searchParams` never expand. Reach for them when you genuinely want the wire-level flat keys.

---

## Related

- [BracketKeyExpander](../../utilities/bracket-key-expander.md) — the `voltis/utilities` engine behind this feature: the full grammar, the conflict and array rules, and the prototype-pollution / DoS security contract.
- [PrototypeSafeJson](../../utilities/prototype-safe-json.md) — the guard behind `unsafe_input_key`, for JSON you parse yourself from `request.text()`.
- [Request](./request.md) — the body and query accessors this page expands, the raw-vs-typed access model, and `String coercion` for how `as(...)` turns strings into numbers and booleans.
- [Immutable request input](./immutable-input.md) — the expanded view you read here is a frozen, read-only record; how to normalise it and carry computed data instead of rewriting it.
- [Input transforms](./input-transforms.md) — `TrimStrings` / `ConvertEmptyStringsToNull` run over the expanded view, so nested leaves are normalised too.
- [Request size limits](./request-size-limits.md) — the sibling body-layer guard: `http.maxBodySize` and the `413` cap that fires before expansion runs, with the same fail-loud boot posture.
- [Form Requests](../../validation/form-requests.md) — `request.validate(...)` whole-payload validation (JSON today) and the `v.*` validator vocabulary that types individual expanded fields.
- [Config and env in production](../../deployment/config-and-env-in-production.md) — how `config/http.ts` reaches a deployed, compiled app.

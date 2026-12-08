# BracketKeyExpander

`BracketKeyExpander` turns a flat list of bracket-notation keys into a nested object / array structure — it is the parser behind Voltis's form-body and query-string expansion (`user[name]` → `{ user: { name } }`, `tags[]` → an array):

```typescript
import { BracketKeyExpander } from 'voltis/utilities';

const expander = new BracketKeyExpander();

expander.expand([
    ['user[name]', 'Ada'],
    ['user[age]', '30'],
    ['tags[]', 'x'],
    ['tags[]', 'y'],
]);
// { user: { name: 'Ada', age: '30' }, tags: ['x', 'y'] }
```

It exists because HTML forms and REST query strings have encoded structure for decades — `user[address][city]`, `items[0][sku]`, `filter[status]=active` — but the wire hands you a *flat* list of key/value pairs. Rebuilding the nested shape by hand is fiddly to get right and dangerous to get wrong: you have to track which nodes are arrays and which are objects, honour array indices and re-pack them densely, resolve `array`-vs-`object` and `scalar`-vs-`container` conflicts, and — the sharp one — never let a `__proto__` key reach `Object.prototype`. `BracketKeyExpander` is that build done once, safely, as a reusable primitive. The framework's form-body and query-string accessors are each a single `expand()` call over the wire's key/value pairs.

## The API

You construct one (its limits are fixed at construction) and call `expand()` on it:

```typescript
const expander = new BracketKeyExpander(options?: Partial<BracketKeyExpanderOptions>);

expander.expand(entries: Iterable<readonly [string, unknown]>): Record<string, unknown>;
```

- **`expand(entries)`** consumes any iterable of `[key, value]` pairs — an array of tuples, a `Map`, or directly `URLSearchParams.entries()` / `FormData.entries()`. It returns a fresh **null-prototype** object holding the nested structure. Leaf values are opaque (`unknown`) and pass through untouched — a multipart `File` lands as a leaf exactly like a string.
- It is **encoding-agnostic**: it knows nothing about HTTP, `FormData`, or query strings, so the same engine serves form bodies, query strings, and any other bracket-keyed input.
- It is **stateless after construction**, so a single instance can be reused for every request and every surface.

```typescript
import { BracketKeyExpander } from 'voltis/utilities';

const expander = new BracketKeyExpander();

// Straight from the platform's parsed inputs — no glue:
expander.expand(new URLSearchParams('filter[status]=active&sort[]=name').entries());
// { filter: { status: 'active' }, sort: ['name'] }
```

### Limits

`BracketKeyExpanderOptions` carries two denial-of-service guards. Both have secure defaults, so a no-argument expander is already safe:

| Option | Default | Guards against |
| --- | --- | --- |
| `maxDepth` | `16` | A single key nesting too deep (`a[b][c]…`), counted in path segments (`a` = 1, `a[b]` = 2) |
| `maxFields` | `1000` | Too many input entries — the breadth of one payload |

Breaching either **throws** — `MaxNestingDepthExceededError` for depth, `MaxFieldCountExceededError` for the field count — and both extend `KeyExpansionError`, so you can catch the family or a specific cause:

```typescript
import { BracketKeyExpander, MaxNestingDepthExceededError } from 'voltis/utilities';

const strict = new BracketKeyExpander({ maxDepth: 2 });

try
{
    strict.expand([['a[b][c]', 'x']]);   // 3 segments — over the limit
}
catch (error)
{
    if (error instanceof MaxNestingDepthExceededError)
    {
        // error.key === 'a[b][c]', error.depth === 3, error.maxDepth === 2
    }
}
```

In HTTP these errors are caught at the request boundary and rendered as a `400` — see [Input expansion](../core-concepts/http/input-expansion.md).

## Grammar and semantics

A key is a **root** followed by zero or more `[segment]` groups. How each segment is classified is what determines the shape.

### Objects and arrays

- **Named segments build objects.** `user[name]` → `{ user: { name } }`; `a[b][c]` nests three levels deep.
- **Array markers build arrays.** A segment that is `[]` (append) or a **canonical index** (`[0]`, `[1]`, `[42]` — digits with no leading zero) makes its container an array:
  - `tags[]=x&tags[]=y` → `{ tags: ['x', 'y'] }` (each `[]` appends).
  - `a[0]=x&a[1]=y` → `{ a: ['x', 'y'] }`; out of order, `a[1]=y&a[0]=x` → `{ a: ['x', 'y'] }` (indices order the result).
  - `items[0][sku]=A&items[1][sku]=B` → `{ items: [{ sku: 'A' }, { sku: 'B' }] }`.

Arrays are always **dense** — gaps are removed, never filled with `undefined`. `a[2]=x&a[5]=y` → `{ a: ['x', 'y'] }`, and a huge index like `a[999999]=x` yields a one-element array (the build is allocation-safe — it never sizes a backing array to the index).

### Arrays are opt-in — repeated bare keys are last-wins

A **bare repeated key** is *not* arrayed; the last value wins:

```typescript
expander.expand([['colour', 'red'], ['colour', 'blue']]);
// { colour: 'blue' }   — NOT ['red', 'blue']
```

This is deliberate: implicitly arraying duplicate plain keys is the HTTP Parameter Pollution footgun — a field you expect to be a single string silently becomes an array. Arrays stay explicit: `colour[]=red&colour[]=blue` is how you ask for `['red', 'blue']`.

### Conflicts resolve leniently — never an error

Ambiguous input is a client mistake, not abuse, so it resolves predictably instead of throwing:

- **array ↔ object** at one node coerces to an **object**; any indices already placed survive as string keys. `a[0]=x&a[k]=y` → `{ a: { '0': 'x', 'k': 'y' } }`.
- **scalar ↔ container** under one key is **last-write-wins**. `a=1&a[b]=2` → `{ a: { b: '2' } }` (the later structural write replaces the scalar); `a[b]=2&a=1` → `{ a: '1' }`.
- A **non-canonical numeric** segment — a float (`1.5`), a sign (`-1`), or a leading-zero form (`01`, `00`) — is a *named key*, not an index, so it produces an object: `a[01]=x` → `{ a: { '01': 'x' } }`. This matches how JavaScript itself decides what is an array index, and stops a leading-zero key silently producing a surprising multi-element array.
- A **malformed key** — unbalanced or trailing brackets (`a[`, `a[b`, `a[b]c`) — is never reinterpreted; it is stored verbatim as a single top-level key so the value is preserved, not silently mis-parsed.

## The security contract

`expand()` adopts a hardened posture by default — the kind of thing a library like `qs` leaves to opt-in flags — with no way to turn it off:

- **Expansion never reaches a prototype.** Every container is a null-prototype object, and the dangerous keys (`__proto__`, `constructor`, `prototype`) are written with `Object.defineProperty`. Such a field is kept as own data rather than reaching any prototype — it is **neutralised, not rejected**. A payload like `__proto__[admin]=1` lands as an own `__proto__` data property holding `{ admin: '1' }` and never mutates `Object.prototype`. The key is still there, though: copying the result into an ordinary object with `Object.assign()` or a deep merge would replace that object's prototype. Refuse such keys before merging the result, with [`PrototypeSafeJson.sanitise()`](./prototype-safe-json.md), as the HTTP layer does before a request's form body or query string reaches your code ([Input expansion](../core-concepts/http/input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key)).
- **Two fail-loud DoS limits.** `maxDepth` and `maxFields` (above) bound per-key nesting and payload breadth. There is no array-index limit, because the map-based build never allocates by index.
- **Arrays are dense, index-ordered, and never implicit.** No sparse `undefined` holes, and a bare duplicate key is never silently arrayed (the HPP guard above).

These are guarantees, not configuration.

## Where it is used

- **[Input expansion](../core-concepts/http/input-expansion.md)** — the framework wires one `BracketKeyExpander` (configured from `http.bracketExpansion`) into both form-body and query-string parsing, so `request.body.all()` and `request.query.all()` return the nested structure. This is the primitive's first-class consumer.
- **Any bracket-keyed input of your own** — a CSV import, a legacy integration, a custom DSL where flat `a[b][c]` keys need rebuilding into a tree. The engine knows nothing about HTTP; it is just safe key-expansion arithmetic over key/value pairs.

---

## Related

- [Input expansion](../core-concepts/http/input-expansion.md) — the first-class consumer: how form bodies and query strings are expanded, the `http.bracketExpansion` limits, and the `400 malformed_input` the DoS errors render as.
- [StringLeafWalker](./string-leaf-walker.md) — the sibling structure primitive: where this *builds* a nested tree from flat keys, `StringLeafWalker` *transforms* the leaves of an existing one (the two compose in the form-body path).
- [Result](./result.md) — another `voltis/utilities` primitive: typed success/failure returns for functions where failure is part of the API surface.
- [ByteSize](./byte-size.md) — the sibling value primitive: IEC binary units to plain byte counts for size settings.
- [PromiseSettlement](./promise-settlement.md) — another `voltis/utilities` primitive: bounded waiting on a promise with leak-free timers.
- [PrototypeSafeJson](./prototype-safe-json.md) — the sibling boundary guard: prototype-safe JSON parsing and sanitising (own `__proto__` / `constructor.prototype` keys rejected or stripped).
- [PlainDataCodec](./plain-data-codec.md) — the sibling boundary primitive: what counts as plain data on its way into a JSON store and back, the rules job payloads, queued events and session values share.

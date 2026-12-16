# Input transforms

Input transforms reshape the **parsed request body** before your handler runs. They are the framework's place for application-wide, predictable normalisation of inbound data — the kind of thing you would otherwise repeat in every controller: trimming stray whitespace off every string, turning an empty form field into a real `null`.

Two built-ins ship enabled in a new app, declared **visibly and removably** on the HTTP kernel:

- **`TrimStrings`** — trims leading and trailing whitespace from every string value in the body, apart from a field whose name contains `password`, and everything nested under one, which is left as it was typed: a password is hashed exactly as the visitor entered it. The names are judged at every depth, so `user[password]` and both fields of `password[current]` and `password[new]` are left alone. To leave other fields alone too, extend `TrimStrings`, override its `neverTrimmedNames()` to return every name to leave alone, and list your subclass on the kernel in its place.
- **`ConvertEmptyStringsToNull`** — converts every empty string (`""`) to `null`.

Together they mean a handler reading `request.body.get("nickname")` never has to decide whether `"  "`, `""`, and a missing field are three different things — by the time it reads, they have all collapsed to `null`.

```typescript
// Form post:  name=%20%20%20&nickname=&age=30
await context.request.body.get("name");      // null   — "   " trimmed to "", then to null
await context.request.body.get("nickname");  // null   — "" converted to null
await context.request.body.get("age");       // "30"   — untouched
```

---

## At a glance

- **Declared on the HTTP kernel.** An ordered `inputTransforms` list on `bootstrap/HttpKernel.ts`. The framework base defaults to `[]`; the `create-voltis` scaffold ships the two built-ins so you can see and remove them.
- **Order is apply order.** `[TrimStrings, ConvertEmptyStringsToNull]` turns `"   "` → `""` → `null`. Reverse them and `"   "` survives.
- **Applied once, at the parse layer, before your handler.** Reflected in `request.body.*` (`get` / `all` / `only` / …) **and** in `request.json()`.
- **The raw bytes are never touched.** `request.bytes()` / `request.arrayBuffer()` always return the body exactly as sent.
- **Form bodies have one deliberate asymmetry.** `request.body.*` reflects the transforms; native `request.formData()` returns the raw `FormData` unchanged — covered in detail [below](#form-bodies-the-formdata-asymmetry).
- **XML bodies are outside the pipeline entirely.** `request.xml()` is parsed and deep-frozen but never transformed — a permanent, deliberate boundary explained [below](#xml-bodies-outside-the-transform-pipeline).
- **Opt out per route or group** with `.withoutInputTransform(...)` — the parse-layer mirror of `.withoutMiddleware(...)`.
- **Write your own** by implementing the one-method `InputTransform` contract and adding the class to the list — it is resolved through the service container (so it may inject **singleton** dependencies) and reused for the app's lifetime, so keep it stateless.

---

## The default kernel

A new app's `bootstrap/HttpKernel.ts` declares the two built-ins on the `inputTransforms` field. Both are imported from `voltis/http`:

```typescript
import type { InputTransformReference, MiddlewareReference } from "voltis/http";
import { ConvertEmptyStringsToNull, HttpKernelDefinition, TrimStrings } from "voltis/http";

export class HttpKernel extends HttpKernelDefinition
{
    // Applied in order to the parsed body of every request, before the handler.
    // Order matters: TrimStrings runs first, so a whitespace-only field
    // collapses to "" and is then converted to null.
    protected override readonly inputTransforms: readonly InputTransformReference[] = [
        TrimStrings,
        ConvertEmptyStringsToNull,
    ];

    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [];
}
```

The list is yours to edit:

- **Remove an entry** to disable that transform application-wide. Drop `ConvertEmptyStringsToNull` and empty strings reach your handlers as `""`.
- **Remove the whole field** (or leave it `[]`) and the framework normalises nothing — the base class default.
- **Reorder** to change the apply order (see [Order matters](#order-matters)).
- **Add your own** class to the list (see [Writing your own transform](#writing-your-own-transform)).

> The two built-ins are a default, not a force-injected behaviour. They appear in your kernel precisely so you can read them, reorder them, or delete them — the framework never adds a transform you cannot see.

---

## Order matters

The list is the **apply order**, and the two built-ins are sequenced deliberately. `TrimStrings` runs first so a whitespace-only field becomes the empty string, which `ConvertEmptyStringsToNull` then turns into `null`:

```typescript
// [TrimStrings, ConvertEmptyStringsToNull]  — the default order
// "   "  --TrimStrings-->  ""  --ConvertEmptyStringsToNull-->  null
```

Reverse them and the whitespace-only value survives, because the conversion only matches an **exact** empty string and runs before the trim:

```typescript
// [ConvertEmptyStringsToNull, TrimStrings]  — reversed
// "   "  --ConvertEmptyStringsToNull-->  "   "  --TrimStrings-->  ""
```

This is why the scaffold ships them in the `[TrimStrings, ConvertEmptyStringsToNull]` order. If you want "a blank-looking field becomes `null`", keep that order.

> `ConvertEmptyStringsToNull` converts only the **exact** empty string `""`. Whitespace is never converted on its own — pair it with `TrimStrings` ahead of it if a whitespace-only field should also become `null`.

---

## Where transforms apply

A transform runs over the **parsed body view**, once, before your handler. That single application is visible through every accessor that reads the parsed body:

| Accessor | Reflects transforms? | Notes |
| --- | --- | --- |
| `request.body.get(name)` / `.all()` / `.only([...])` / `.except([...])` | **Yes** | The typed body view is built from the transformed input |
| `request.body.as(name, v.*)` | **Yes** | Coercion runs on the transformed value |
| `request.json()` / `request.json<T>()` | **Yes** | The whole-body JSON parse applies the same transform |
| `request.formData()` | **No** | Native form parse — see [the asymmetry](#form-bodies-the-formdata-asymmetry) |
| `request.bytes()` / `request.arrayBuffer()` / `request.rawBody()` | **No** | Raw bytes, exactly as sent |
| `request.text()` | **No** | Raw whole-body text |
| `request.xml()` | **No** | Deliberately outside the pipeline — see [XML bodies](#xml-bodies-outside-the-transform-pipeline) |

For a JSON body, the rule is simple — every key-addressable read sees the normalised input:

```typescript
// JSON body:  { "name": "  Ada  ", "nickname": "" }
await context.request.body.get("name");        // "Ada"  — trimmed
await context.request.body.get("nickname");    // null   — "" -> null
await context.request.json();                  // { name: "Ada", nickname: null }
```

---

## Form bodies: the `formData()` asymmetry

This is the one place that surprises people, so it is worth stating plainly. For a form body (`application/x-www-form-urlencoded` or `multipart/form-data`):

- **`request.body.*` reflects the transforms** — the typed body view is built from the transformed record.
- **`request.formData()` returns the raw `FormData` unchanged** — no transform is applied.

The reason is a hard constraint of the Web `FormData` type, not an oversight: a `FormData` value is `string | File` and **cannot hold `null`**. `ConvertEmptyStringsToNull` produces `null`, which `FormData` simply cannot represent. Rather than half-apply the pipeline (trim but not null-convert) and hand back a subtly different shape under the same type, `formData()` is left as the faithful raw accessor and the transformed view lives on `request.body.*`.

```typescript
// Form post:  username=%20alice%20&bio=

// Transformed view — what your handler normally reads:
await context.request.body.get("username");    // "alice"  — trimmed
await context.request.body.get("bio");          // null     — "" -> null

// Raw FormData — untransformed, because FormData can't hold null:
const form = await context.request.formData();
form.get("username");                            // " alice "  — exactly as sent
form.get("bio");                                 // ""          — still the empty string
```

The practical guidance: **read form fields through `request.body.*`** to get the normalised value. Reach for `request.formData()` only when you specifically want the raw, exactly-as-sent form — and remember it skips the pipeline. Multipart `File` parts are returned untouched by both paths (a transform never walks into a file — see [The leaf walker](#the-leaf-walker)).

Form bodies are also **expanded from bracket notation before the transforms run**, so a transform sees and normalises the *nested* structure (`user[name]` as part of `{ user: { name } }`), not the flat wire keys — `TrimStrings` reaches a leaf however deep it nests. See [Input expansion](./input-expansion.md).

---

## XML bodies: outside the transform pipeline

Input transforms never run over a parsed XML body. `request.xml()` sits outside the pipeline **deliberately and permanently** — a decided boundary, not a gap awaiting implementation — for three reasons:

- **XML is not part of the input view.** Transforms normalise the field view — `request.body.*` and the whole-body `request.json()` parse it is built from. `request.xml()` is a standalone whole-document parser, like `request.text()`: you ask for the parsed document, not for fields in the input view, so it follows the raw-accessor rule rather than the field-view rule.
- **Trimming already happens inside the parser.** The hardened XML engine trims the whitespace around every text and attribute value as it parses — `<name>  Ada  </name>` comes back as `"Ada"` — so `TrimStrings` would have nothing left to do.
- **`ConvertEmptyStringsToNull` would rewrite what the document says.** An explicitly-present empty element — `<middleName/>` or `<middleName></middleName>` — parses to `""`, and in XML that presence is *meaningful*: "this field exists and is empty" is a different statement from "this field is absent" (PATCH-style clear-this-field semantics, flag elements). Converting it to `null` would silently erase that distinction — precisely the hidden, surprising normalisation Voltis refuses to perform. JSON's `""` carries no such presence convention, which is why the conversion is safe on the field view and wrong here.

`request.xml()` still gets the rest of the body contract: it parses through the [hardened XML engine](./xml.md#security-parsing-untrusted-xml-safely) and the result is **deep-frozen** like `request.json()`. To normalise an XML payload, derive from it in the handler — `structuredClone(await request.xml())` for a fully mutable copy — exactly as you would any other [frozen input](./immutable-input.md#the-escape-hatches).

---

## Opting out per route or group

To drop a transform for a specific route, chain `.withoutInputTransform(...)` on it. The transform still runs for every other route — only this route's parsed input skips it:

```typescript
import { ConvertEmptyStringsToNull } from "voltis/http";

// This endpoint stores values verbatim — an empty string must stay "", not null.
router.post("/preferences", PreferencesController.store)
    .withoutInputTransform(ConvertEmptyStringsToNull);
```

Call it on a **route group** and every route in the group inherits the exclusion (including nested groups):

```typescript
router.group({ prefix: "/raw" }, (group) =>
{
    group.withoutInputTransform(TrimStrings, ConvertEmptyStringsToNull);

    group.post("/notes", NotesController.store);     // both transforms excluded
    group.post("/tags", TagsController.store);       // both transforms excluded
});
```

`.withoutInputTransform(...)` is the parse-layer mirror of [`.withoutMiddleware(...)`](../middleware.md#applying-middleware-to-routes), with one simplification: **identity is the class reference itself.** Pass the transform class exactly as it appears on the kernel's `inputTransforms` list — there are no string keys, aliases, or bound instances to resolve (unlike middleware, which also handles groups and aliases). Excluding a transform that the kernel never declared is a harmless no-op.

> There is no group **option** for input transforms — no `inputTransforms` key in the group options object. Exclusion is always the `.withoutInputTransform(...)` **method**, on both routes and groups. A route never *adds* a transform; the apply order is fixed by the kernel, and routes may only opt out of entries.

---

## Writing your own transform

A transform is any class implementing the `InputTransform` contract — a single `apply` method that receives the parsed input and returns the transformed input:

```typescript
import type { InputTransform } from "voltis/http";

export class LowercaseEmails implements InputTransform
{
    public apply(input: unknown): unknown
    {
        if (input !== null && typeof input === "object" && "email" in input)
        {
            const record = input as Record<string, unknown>;

            if (typeof record.email === "string")
            {
                record.email = record.email.toLowerCase();
            }
        }

        return input;
    }
}
```

Add the class to the kernel's `inputTransforms` list, in the position you want it to run:

```typescript
protected override readonly inputTransforms: readonly InputTransformReference[] = [
    TrimStrings,
    ConvertEmptyStringsToNull,
    LowercaseEmails,
];
```

`apply` receives `unknown` because a body can be any parsed JSON value — an object, an array, a scalar, or `null`. Guard before you reshape, exactly as the example does, and **always return the result** — the framework threads each transform's return value into the next and reads it back. You may mutate an object or array input in place and return it (the input is the freshly-parsed body, not shared, so no defensive copy is needed); a primitive root must be returned as a new value, since a string or number cannot be mutated in place.

Whatever the shape, return **data** — plain objects, arrays, and primitives, with any multipart `File` parts left in place. A transform must never insert a non-cloneable value (a function, symbol, promise, or stream): the transformed body is shared with `request.validate(...)`, whose mutable working copy is taken with `structuredClone`, and a non-data value makes that snapshot fail loud with a framework error naming the transform layer as the culprit.

When your transform is really "do X to every string", you do not have to hand-roll the recursion. The built-ins keep it to one line each with [`StringLeafWalker`](../../utilities/string-leaf-walker.md) — a public `voltis/utilities` primitive that applies a per-leaf function to every string in a nested structure, skipping `File` / `Date` and staying prototype-pollution safe. Your transform can use the exact same primitive:

```typescript
import type { InputTransform } from "voltis/http";
import { StringLeafWalker } from "voltis/utilities";

// "Do X to every string" — one walk, exactly like TrimStrings.
export class UppercaseStrings implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return StringLeafWalker.walk(input, (leaf) => leaf.toUpperCase());
    }
}
```

Reach for the per-key guard pattern above only when your transform cares about *specific* fields rather than every string.

### Construction and dependency injection

You list the **class**, never an instance — the framework resolves each transform through the service container **once**, then reuses that single instance for the application's lifetime. Because resolution goes through the container, **a transform may declare constructor dependencies and they are injected**: a userland transform's dependencies are wired automatically from the type AST; the two built-ins, being framework classes, are registered as framework singletons instead, but to your transform that distinction is invisible.

One way a transform differs from a controller or middleware: it is a **process-lifetime singleton**, not a per-request object. The container resolves it once and caches it — there is no request-scoped store — so inject only application-lifetime **singletons**. What happens with the other lifetimes:

- **A request-scoped dependency is refused.** The first request that runs the transform fails with `RequestScopedTransformDependencyError`, which names the transform and the service, and so does every request after it. Kept with the transform, the service would be shared by every request. Work that needs a request-scoped service belongs in a [middleware](../middleware.md), which is built for each request.
- **A transient dependency is built once with the transform** and kept with it for every later request. Nothing refuses it, so take one only when a single shared instance is what you want.

For the same reason a transform must hold no per-request state of its own.

The kernel field types each entry as `InputTransformReference` — the container-constructible class shape (`ServiceConstructor<InputTransform>`) — so both a no-argument transform and one with injected collaborators are valid list entries:

```typescript
import type { InputTransform, InputTransformReference } from "voltis/http";
import { HttpKernelDefinition, TrimStrings } from "voltis/http";
import { ProfanityList } from "@modules/Moderation/Infrastructure/Services/ProfanityList";

// A transform that depends on a userland service. The container resolves
// `ProfanityList` and injects it when it constructs the transform.
export class StripProfanity implements InputTransform
{
    private readonly profanityList: ProfanityList;

    public constructor(profanityList: ProfanityList)
    {
        this.profanityList = profanityList;
    }

    public apply(input: unknown): unknown
    {
        if (input !== null && typeof input === "object" && "comment" in input)
        {
            const record = input as Record<string, unknown>;

            if (typeof record.comment === "string")
            {
                record.comment = this.profanityList.redact(record.comment);
            }
        }

        return input;
    }
}

export class HttpKernel extends HttpKernelDefinition
{
    // A DI'd transform sits in the same list as the no-arg built-ins.
    protected override readonly inputTransforms: readonly InputTransformReference[] = [
        TrimStrings,
        StripProfanity,
    ];
}
```

Most transforms stay self-contained — a pure body-reshaping step. Reach for an injected dependency only when the reshaping genuinely needs a collaborator (a lookup table, a policy service); for a simple tuneable value, read it from `config(...)` inside `apply` rather than introducing a constructor parameter.

> **Injected dependencies are validated at first request, not at boot.** A transform's constructor dependencies are resolved — and therefore checked — the first time the transform runs, so an unsatisfiable dependency surfaces on that first request rather than at startup. Boot-time validation of transform references is a planned enhancement; for now this matches how global middleware is validated.

### Where userland transforms live

Input transforms are the **inbound counterpart to middleware**, so they live alongside the other interface concerns:

| Location | Scope |
| --- | --- |
| `shared/Interface/InputTransforms/` | App-wide transforms |
| `modules/<Module>/Interface/InputTransforms/` | A module's own transforms |

This mirrors `Interface/Middleware/` (inbound request behaviour) and is distinct from `Interface/Resources/`, which shapes **outgoing** responses. Inbound normalisation → `InputTransforms/`; outbound shaping → `Resources/`.

---

## How it works (under the hood)

You can use input transforms without reading this section. It is here for the developer who wants to know *why* this is a separate concept from middleware, and what the framework guarantees.

### Why it is not middleware

It would be tempting to do this as a middleware that mutates the body. It cannot work cleanly, and the reason is the body lifecycle:

- **Voltis parses the body lazily.** Nothing reads or parses the body until a handler (or middleware) first asks for it. A middleware that wanted to normalise the body would have to *force* a parse early, defeating the laziness for every request — even ones whose handler never touches the body.
- **The parsed input view is frozen.** Once built, the body view (`request.body.*`) is immutable — `Object.freeze`d so nothing downstream can quietly rewrite what another layer already read. A mutating middleware would have nothing it is allowed to mutate.

A transform sidesteps both problems by running at exactly the right moment: **at body-view build time, before the freeze.** It reshapes the parsed input while it is still being assembled, and the result is then frozen and shared. That is a parse-layer concern, one lifecycle phase earlier than request/response middleware — which is why transforms have their own ordered list, independent of the middleware pipeline order.

### Raw bytes vs the input view

The framework keeps two distinct views of the body, and transforms only ever touch one:

- **The raw accessors** — `request.bytes()`, `request.arrayBuffer()`, `request.rawBody()`, `request.text()`, and the native `request.formData()` — hand back the body exactly as sent: untransformed, and (for the byte / form accessors) mutable. The runner never runs on any of these.
- **The transformed input view** — `request.body.*` and `request.json()` — is where the transform runner is applied, once, and memoised. Both are **deep-frozen** read-models afterwards: `request.body.*` is the frozen field view, and `request.json()` hands back the same frozen parsed structure (nested included), so a nested write throws rather than silently corrupting what a later read sees. `structuredClone(...)` it when you need a mutable copy.
- **`request.xml()`** parses through the hardened XML engine and is **deep-frozen** like `json()`, but is **not** run through the input-transform pipeline — see [XML bodies: outside the transform pipeline](#xml-bodies-outside-the-transform-pipeline) for why.

So a transform can never corrupt the original payload: if you need the bytes as they arrived (signature verification, a raw passthrough, a non-UTF-8 body), the raw accessors are always untouched. (Reading a non-UTF-8 body is covered in [Character encoding](../../architecture/character-encoding.md#reading-a-non-utf-8-body).)

### Resolved through the container

Every transform is resolved through the service container from the class you list, then **cached for the application's lifetime** — resolved once, not per request. The two built-ins are registered as framework singletons (framework classes are not in the userland type scan); a userland transform resolves via the dependency-map path, which is why **it may declare injected constructor dependencies** — the container wires them the same way it wires a controller's. The difference is lifetime: unlike a per-request controller, the transform instance is a singleton, so its dependencies should be singletons too. The kernel composes the active transforms for each request into a single runner and threads that onto the request — so the request value object invokes one opaque function and never resolves transforms itself.

### The leaf walker

The built-ins share one traversal, [`StringLeafWalker`](../../utilities/string-leaf-walker.md) — a public `voltis/utilities` primitive your own transforms can use too (see [Writing your own transform](#writing-your-own-transform)). Its safety contract is worth knowing because it shapes what a transform sees:

- **Only plain objects and arrays are recursed into.** A `File` part, a `Date`, or any other non-plain object is returned untouched — so a **multipart file is never walked**, and a class instance in a JSON-derived structure is left alone.
- **Prototype-pollution safe.** `JSON.parse` can surface `__proto__` as an own key; the walker writes the dangerous keys (`__proto__`, `constructor`, `prototype`) with an own-property definition rather than a plain assignment, so a malicious body can never reach `Object.prototype`.
- **Transformed in place, then frozen.** The parsed structure is mutated once during the build, then frozen, so every accessor that shares it sees the same transformed data.
- **Time that grows with the body's size alone.** The walk keeps its own stack, so no depth overflows it, and `TrimStrings` judges each field's name once, as the walk reaches it, rather than once for every string under it. A JSON body is held to the [JSON body limits](./request-size-limits.md#the-shape-of-a-json-body) before any transform runs.

If you write a transform that operates per-string (like the built-ins), this is the kind of walk you want — recurse plain objects and arrays, leave everything else alone.

### Smart normalisation

`ConvertEmptyStringsToNull` is a deliberate, transparent, opt-out-able **smart normalisation** — the framework reshaping inbound data to spare you a repetitive manual step, visibly (it is in your kernel) and reversibly (remove it, or exclude it per route). This is exactly the posture the [character-encoding rules](../../architecture/character-encoding.md#a-note-on-normalisation) describe: normalise where it helps, never behind your back. It is distinct from *corruption* (truncation, mojibake) and from *repairing invalid input* — malformed inbound bytes still fail loud via the strict UTF-8 decoder; they are never quietly "normalised" into validity.

### Relationship to validation

Two reshaping mechanisms exist, and they sit at different altitudes:

| Concern | Tool | Scope |
| --- | --- | --- |
| **Framework-wide** normalisation of every body | Input transforms (this page) | Every request, declared on the kernel |
| **App- or field-specific** reshaping for one endpoint | A Form Request's [`prepare()`](../../validation/form-requests.md#the-prepare-override) + the `normalise()` helper | One validated payload |

Input transforms run first, at the parse layer, on every request's body. `prepare()` runs later, inside `request.validate(...)`, over the already-parsed (and already-transformed) body for that one endpoint. Use a transform for "every request should have its strings trimmed"; use `prepare()` for "this endpoint's `tags` field should be de-duplicated and its `email` lowercased". The two compose cleanly — by the time `prepare()` sees the body, the kernel's transforms have already run.

---

## Related

- [Request](./request.md) — the body accessors (`request.body.*` and `request.json()`, which are transformed and deep-frozen; `request.formData()` and `request.bytes()`, which are raw and mutable) whose transformed-vs-raw behaviour this page defines.
- [Immutable request input](./immutable-input.md) — why a transform is *the* place to normalise inbound data: the input view is frozen, so transforms (which run before the freeze) are how you reshape it.
- [Input expansion](./input-expansion.md) — bracket-notation form bodies are expanded into nested objects / arrays *before* these transforms run, so a transform normalises the nested leaves.
- [Middleware](../middleware.md) — the request/response pipeline a transform is deliberately *not* part of; `.withoutInputTransform(...)` mirrors `.withoutMiddleware(...)` one layer earlier.
- [Request size limits](./request-size-limits.md) — the other body-layer guard: the `413` cap that fires before a transform ever runs.
- [Form Requests](../../validation/form-requests.md) — `prepare()` and `normalise()`, the per-endpoint reshaping that runs after the kernel's transforms.
- [Character encoding](../../architecture/character-encoding.md) — the UTF-8 boundary and the smart-normalisation rule that `ConvertEmptyStringsToNull` is an instance of.
- [StringLeafWalker](../../utilities/string-leaf-walker.md) — the `voltis/utilities` primitive the built-ins ride on; reach for it when your own transform is "do X to every string".

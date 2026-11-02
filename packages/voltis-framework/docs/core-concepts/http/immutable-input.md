# Immutable request input

Voltis treats the data a client sends — the query string, the request body, and route parameters — as an **immutable, read-only record of what arrived on the wire**. You read from it; you never write to it. The parsed input view is frozen once built, so an accidental write fails loud rather than silently corrupting state another layer already read.

This is a deliberate, opinionated stance, and it is different from what you may be used to. If you come from Express (`req.body.x = y`), Laravel (`$request->merge([...])`), or Rails (`params[...] = ...`), the reflex is to mutate the request object in place. **In Voltis that write is rejected.** This page explains why, and — more importantly — the clean, first-class way to do everything you would have reached for mutation to do.

> **The one-sentence model:** *read* input through `request.*`; *derive* new values from it by **validating into a typed object** (or copying) rather than rewriting it in place; *normalise* app-wide with [input transforms](./input-transforms.md); and *carry forward* what you compute with the [`context` state map](./context.md#the-state-map).

---

## Why input is immutable: separation of concerns

At its heart this is **separation of concerns applied to a single request**. Two different kinds of data flow through a handler, and conflating them is where bugs breed:

1. **What the client sent** — the query string and body. A *fact* about this request; it should never change after it arrives.
2. **What your code computed** — a resolved tenant, a derived flag, a normalised value. This is *your app's* data, not the client's.

Mutable-first frameworks put both on one `req` object, and that is where **action at a distance** creeps in: a middleware rewrites `req.body.role`, and three layers later a handler reads a value the client never sent, with nothing to explain how it got there. The request is no longer a trustworthy record of the input.

Voltis keeps the two in **separate channels**, and that separation *is* the design:

- **Input is a frozen read-model** — `request.body.*`, `request.query.*`, `request.params`. Always exactly what the client sent, guaranteed untampered.
- **Computed data lives in the [state map](./context.md#the-state-map)** — `context.set(...)` / `context.get(...)`. Explicit, request-scoped, yours to write.

Because they are genuinely different concerns, **you never reach for one to do the other's job**: you don't rewrite input to "pass data along" (that is the state map), and you don't stash client input in the state map (that is the input view). There is no ping-ponging between the two — normalising a field in a handler is just a local variable (below), and the state map only comes out for data you *computed* and want to share *forward*. The payoff is **trust**: input you can rely on never having been changed downstream, a clean line between client data and app data, and accidental writes that fail loud instead of silently corrupting a shared object. The only cost is a small shift away from the mutate-in-place habit.

### The bug classes the freeze eliminates

Separation of concerns is the principle; these are the concrete failures it prevents. Each is real, hard to debug after the fact, and gets worse as an application and its team grow:

- **Aliasing corruption of the shared view.** The body is parsed **once** and memoised — `request.body.get(...)`, `request.body.all()`, and `request.json()` all read the same shared structure. If it were writable, `(await request.body.all()).user.role = "admin"` would silently change what every later reader receives, because they all alias the same object. Frozen, that write throws a `TypeError` at the guilty line instead.
- **Action-at-a-distance tampering.** The failure sketched above: one layer rewrites a field, and a handler far away reads a value the client never sent, with nothing in its own code to explain where it came from. Freezing makes tampering structurally impossible, so "what did the client send?" always has exactly one answer.
- **Inconsistent reads across `await`s.** Handlers suspend constantly — validation, database calls, `Promise.all` over parallel work. If input were mutable, a field read before an `await` could differ from the same field read after it, depending on what else ran in between. A frozen view cannot change mid-request, so a read returns the same data at every point in the request's lifetime.
- **Forensic integrity.** Error reports, audit trails, and request logs capture input. Because the view cannot be rewritten after the parse, what you record is exactly what every handler acted on — an incident investigation can trust the logged input rather than wondering which layer massaged it first. (Beneath even the sanctioned [input transforms](./input-transforms.md), the raw accessors — `request.text()` / `request.bytes()` — remain the byte-exact wire record.)

---

## "But I want to change the input"

Almost always, "change the input" means *deriving a new value* from it — never rewriting what the client sent. Reach for these, roughly in order:

### Validate it into a typed object — the recommended default

The primary pattern for anything you will persist or act on. `request.validate(...)` runs your Form Request schema and hands back a fresh, typed, **mutable** object — so you tweak it, add fields, and forward it wherever you like, without ever touching the frozen input:

```typescript
// Illustrative — PostController's store action, over the Blog module's StorePostRequest and PostRepository
const input = await context.request.validate(StorePostRequest);
input.slug = input.slug.toLowerCase();      // a fresh object you own — tweak freely

const post = this.posts.make(input);        // a new row from the validated fields
this.posts.stage(post);
await this.commit();
```

Validating first is also what keeps you clear of **mass assignment**: you act on a schema-checked object holding only the fields the schema declares, never the raw request blob. The schema is the allow-list here: `make(input)` passes on every field it declares, so declare only the fields a client may set. Reach for this by default — the frozen input is never in your way, because you work with the validated result. See [Form Requests](../../validation/form-requests.md), and [Table repositories — Mass assignment](../../database/orm/table-repositories.md#mass-assignment) for what a new row takes.

### A one-off tweak in a handler → a local variable

For a single field you want to massage right where you use it, just read it into a local. This is normal clean code, not a workaround: you are *deriving a new value*, not rewriting what the client sent — and it never touches the state map.

```typescript
// Illustrative — inside a handler.
const email = ((await context.request.body.get("email")) as string).toLowerCase();
// use `email` from here — the request input is untouched
```

You do **not** need an input transform for a one-off like this; transforms are for normalisation you want applied *everywhere*, automatically.

### Copy the whole blob to modify → spread or `structuredClone`

When you want the whole parsed object but with some fields changed — and you are not going through a Form Request — copy it. The frozen original stays intact and you own the copy:

```typescript
// Shallow copy with overrides — ideal for top-level tweaks:
const data = { ...(await context.request.body.all()), status: "pending" };

// Deep mutable copy — when you also need to edit nested fields:
const draft = structuredClone(await context.request.body.all()) as Record<string, unknown>;
draft.status = "reviewed";
```

Spread is shallow (nested objects stay frozen); `structuredClone` gives a fully mutable deep copy. There is no bespoke clone helper because the language already provides both — and validating first (above) usually means you need neither.

### App-wide normalisation → an input transform

To reshape the parsed body *before any handler reads it* — trim strings, lowercase an email, strip a field — write an [input transform](./input-transforms.md). It runs at the parse layer, **before the view is frozen**, so the normalised value is simply what every accessor returns:

```typescript
import type { InputTransform } from "voltis/http";

// Runs over every parsed body, before your handler — the normalised value is
// what `request.body.get("email")` returns.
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

Add it to your kernel's `inputTransforms` list and it applies application-wide; opt a route out with `.withoutInputTransform(...)`. The two built-ins (`TrimStrings`, `ConvertEmptyStringsToNull`) work exactly this way. See [Input transforms](./input-transforms.md).

### Forward-looking data you computed → the state map

To make a value your middleware *computed* available to handlers further down the pipeline — a resolved tenant, an evaluated feature flag, a derived pricing context — put it in the [`context` state map](./context.md#the-state-map), not on the request. It is your app's data, so it travels in your app's channel:

```typescript
import {
    HttpStatus,
    Middleware,
    type Context,
    type HttpResponse,
    type MiddlewareNext,
} from "voltis/http";

// Illustrative — assumes an injected tenant repository and a `Tenant` type.
export class ResolveTenantMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const host = context.request.host();                 // input: what the client sent
        const tenant = await this.tenants.findByHost(host);  // computed: your app's data

        if (tenant === null)
        {
            return context.response.text("Unknown tenant", HttpStatus.NOT_FOUND);
        }

        // Forward-looking computed data — NOT a mutation of the input.
        context.set("tenant", tenant);

        return next();
    }
}
```

Every handler behind it reads the tenant back with the same key — resolved once, shared cleanly, and the request input untouched:

```typescript
// Illustrative — assumes a `Tenant` type for the stored value.
const tenant = context.get<Tenant>("tenant");
```

The separation is the point: the raw host is *input* (frozen), the resolved `Tenant` is *computed app data* (yours, in the state map). Jamming the tenant onto the request would blur exactly the line this design keeps clean. See [the state map](./context.md#the-state-map) for the full `set` / `get` / `has` / `delete` surface.

---

## Reading input

Reading is the whole point of the input view, and it has a rich typed surface — `get`, `has`, `filled`, `only`, `except`, `all`, and the typed `as` / `tryAs` coercion against the `v.*` validators — across all three sources:

```typescript
const email = await context.request.body.as("email", v.string().required().email());
const page = await context.request.query.as("page", v.number().integer().min(1).optional());
const id = context.request.param("id");
```

Bracket-notation keys are expanded into nested objects and arrays on the way in (`user[name]`, `tags[]`) — see [Input expansion](./input-expansion.md). The full accessor reference lives on the [Request](./request.md) page.

---

## The escape hatches

The frozen view is a convenience layer, never a wall. The raw, unprocessed input is always reachable:

| You want… | Reach for | Notes |
| --- | --- | --- |
| The raw query params | `request.url.searchParams` | A native `URLSearchParams` — mutable, the exact wire values |
| The raw form | `request.formData()` | The native `FormData`, untransformed and unexpanded — mutable |
| The raw whole body | `request.text()` / `request.bytes()` / `request.arrayBuffer()` | Exactly-as-sent bytes / text — no parsing, transform, or freeze |
| A mutable copy of the parsed body | `structuredClone(await request.json())` | `request.json()` / `request.xml()` are themselves deep-frozen — clone for a writable version |

Freezing blocks only *rewriting* input in place — **reading it is completely unrestricted.** You can iterate it, hand it to a validator, serialise it, and send it straight back to the client (`return context.response.json(await request.body.all())`); a frozen object reads and serialises exactly like any other. The only thing you cannot do is mutate it — and when you need a mutable version, you validate it or copy it (see [above](#but-i-want-to-change-the-input)), never rewrite the shared original.

---

## How Voltis compares

| | Express / Laravel / Rails | Voltis |
| --- | --- | --- |
| Request input | mutable (`req.body.x = y`, `$request->merge`) | **frozen read-model** |
| Normalise before handler | mutate in middleware | **input transform** (pre-freeze) |
| Forward computed data | stick it on `req` | **`context` state map** |
| Modify input, then forward it | mutate `req` in place | **validate to a typed object** (or spread / clone a copy) |

This is a stronger stance than the mainstream default — a trade of familiarity for correctness and a cleaner separation of concerns. It is a deliberate fit with Voltis's security-first, fail-loud posture: the input is a fact you can trust, and everything you derive from it has its own honest, request-scoped home.

---

## Related

- [Request](./request.md) — the full read surface: typed query / body / route-parameter accessors, raw access, and content negotiation.
- [Input transforms](./input-transforms.md) — the sanctioned place to normalise inbound data before your handler, running before the view is frozen.
- [Context](./context.md#the-state-map) — the per-request state map (`set` / `get` / `has` / `delete`), the home for forward-looking computed data.
- [Input expansion](./input-expansion.md) — how bracket-notation keys become the nested input view you read.
- [Middleware](../middleware.md) — the pipeline where you read input and stash forward-looking state, and the response-return contract.
- [Request lifecycle](../../architecture/request-lifecycle.md) — where the parse-and-freeze step sits in the journey from socket to response.

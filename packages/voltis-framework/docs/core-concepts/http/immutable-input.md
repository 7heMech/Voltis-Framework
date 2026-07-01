# Immutable request input

Voltis treats the data a client sends — the query string, the request body, and route parameters — as an **immutable, read-only record of what arrived on the wire**. You read from it; you never write to it. The parsed input view is frozen once built, so an accidental write fails loud rather than silently corrupting state another layer already read.

This is a deliberate, opinionated stance, and it is different from what you may be used to. If you come from Express (`req.body.x = y`), Laravel (`$request->merge([...])`), or Rails (`params[...] = ...`), the reflex is to mutate the request object in place. **In Voltis that write is rejected.** This page explains why, and — more importantly — the clean, first-class way to do everything you would have reached for mutation to do.

> **The one-sentence model:** *read* input through `request.*`, *normalise* it before your handler with [input transforms](./input-transforms.md), and *carry forward* anything you compute with the [`context` state map](./context.md#the-state-map) — never by rewriting the input.

---

## Why input is immutable

Mutating the request object in place — the Express/Laravel default — quietly conflates two very different things:

1. **What the client sent.** A fact about this request. It should never change after it arrives.
2. **What your code computed.** The authenticated user, a derived flag, a normalised value. This is *yours*, not the client's.

When both live on one mutable `req`, you get **action at a distance**: a middleware rewrites `req.body.role`, and three layers later a handler reads a value the client never sent, with nothing to point at how it got there. The bug is silent and the request object is no longer a trustworthy record of the input.

Voltis separates the two:

- **Input is a frozen read-model** — `request.body.*`, `request.query.*`, `request.params`. It is always exactly what the client sent.
- **Computed, forward-looking data lives in the [state map](./context.md#the-state-map)** — `context.set(...)` / `context.get(...)`. It is explicit, request-scoped, and never confused with the input.

The payoff is **trust and safety**: input you can rely on never having been tampered with downstream, a clean separation between client data and server-computed data, and accidental writes that fail loud instead of corrupting a shared object. The cost is a small mental-model shift if you come from a mutate-in-place framework — which the rest of this page is about.

---

## "But I want to change the request in middleware"

Almost always, "change the request" means one of two things, and each has a first-class home that is *better* than mutating the input:

### 1. Normalise inbound data → an input transform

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

### 2. Carry something you computed → the state map

To make a value your middleware *computed* available to handlers further down the pipeline — the authenticated user, a feature flag, a request id — put it in the [`context` state map](./context.md#the-state-map), not on the request:

```typescript
import {
    HttpStatus,
    Middleware,
    type Context,
    type HttpResponse,
    type MiddlewareNext,
} from "voltis/http";

// Illustrative — assumes an injected `authService` and a `User` type.
export class AuthMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const token = context.request.bearerToken();

        if (token === null)
        {
            return context.response.text("Unauthorized", HttpStatus.UNAUTHORIZED);
        }

        const user = await this.authService.resolveUser(token);

        // Forward-looking state — NOT a mutation of the input.
        context.set("user", user);

        return next();
    }
}
```

The handler reads it back with the same key — no second lookup, and the request body is untouched:

```typescript
// Illustrative — assumes a `User` type for the stored value.
const user = context.get<User>("user");
```

This is strictly cleaner than `req.user = user`: the value is request-scoped, never serialised to the client, and never mistaken for something the client sent. See [the state map](./context.md#the-state-map) for the full `set` / `get` / `has` / `delete` surface.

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
| The raw form | `request.formData()` | The native `FormData`, untransformed and unexpanded |
| The raw whole body | `request.json()` / `request.text()` / `request.bytes()` | Whole-body parsers, not the field view |

And if you genuinely need a **mutable copy** of parsed input to pass around and rewrite, clone it explicitly — the intent is then visible at the call site rather than hidden in a shared mutation:

```typescript
const draft = structuredClone(await context.request.body.all()) as Record<string, unknown>;
draft.status = "reviewed";   // a copy you own — the request input is untouched
```

That single line is the whole "but I need to mutate it" answer: take a copy you own. What you cannot do is silently rewrite the shared input every other layer reads — which is exactly the bug the immutability prevents.

---

## How Voltis compares

| | Express / Laravel / Rails | Voltis |
| --- | --- | --- |
| Request input | mutable (`req.body.x = y`, `$request->merge`) | **frozen read-model** |
| Normalise before handler | mutate in middleware | **input transform** (pre-freeze) |
| Forward computed data | stick it on `req` | **`context` state map** |
| Need a mutable version | it already is | **clone it** (`structuredClone`) |

This is a stronger stance than the mainstream default — a trade of familiarity for correctness and a cleaner separation of concerns. It is a deliberate fit with Voltis's security-first, fail-loud posture: the input is a fact you can trust, and everything you derive from it has its own honest, request-scoped home.

---

## Related

- [Request](./request.md) — the full read surface: typed query / body / route-parameter accessors, raw access, and content negotiation.
- [Input transforms](./input-transforms.md) — the sanctioned place to normalise inbound data before your handler, running before the view is frozen.
- [Context](./context.md#the-state-map) — the per-request state map (`set` / `get` / `has` / `delete`), the home for forward-looking computed data.
- [Input expansion](./input-expansion.md) — how bracket-notation keys become the nested input view you read.
- [Middleware](../middleware.md) — the pipeline where you read input and stash forward-looking state, and the response-return contract.
- [Request lifecycle](../../architecture/request-lifecycle.md) — where the parse-and-freeze step sits in the journey from socket to response.

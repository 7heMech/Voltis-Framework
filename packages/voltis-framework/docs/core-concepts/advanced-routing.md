# Advanced Routing

This page covers how the Voltis router works internally — the three-tier matching architecture, route specificity, and how parameters are captured and resolved. Understanding this can help you reason about route priority, debug unexpected matches, and design routes that work predictably at scale.

---

## Route Matching Architecture

When a request arrives, Voltis dispatches it through three matching tiers in sequence. The first tier to produce a match wins. This design gives the fastest possible matching for the common case (static paths) while supporting the full range of dynamic route patterns.

```
Request path
     │
     ▼
┌─────────────────────┐
│  Static Route Table │  ← O(1) hash map lookup
└─────────────────────┘
     │ no match
     ▼
┌─────────────────────┐
│  Dynamic Route Trie │  ← segment-by-segment trie traversal
└─────────────────────┘
     │ no match
     ▼
┌─────────────────────┐
│  Regex Route Matcher│  ← fallback regex list, sorted by specificity
└─────────────────────┘
     │ no match
     ▼
   404 Not Found
```

---

## Tier 1 — Static Route Table

All routes whose path contains no dynamic segments are compiled into a plain hash map keyed by the exact path string. Lookups are O(1) and require no segment scanning.

```typescript
// These routes land in the static table
router.get("/",               handler);
router.get("/about",          handler);
router.get("/admin/settings", handler);
```

Static routes always take priority over any dynamic route, regardless of registration order. A static path like `/users/settings` will always win over `/users/:id` even if `/users/:id` was registered first.

---

## Tier 2 — Dynamic Route Trie

Routes containing at least one dynamic segment — named parameters, constrained parameters, wildcards, or greedy wildcards — are compiled into a radix-style trie where each node represents one path segment.

During matching, Voltis walks the trie segment by segment and tests each node type in priority order:

| Priority | Segment Kind | Example Pattern | Description |
|---|---|---|---|
| 1 (highest) | Static child | `/users/settings` | Exact literal match |
| 2 | Constrained param | `:id(\d+)` | Named param with regex constraint |
| 3 | Plain param | `:id` | Named param, any value |
| 4 | Single wildcard | `*` | Any single segment |
| 5 (lowest) | Greedy wildcard | `**` | Rest of the path |

This priority order is applied at each node during traversal, meaning a more specific branch is always explored before a less specific one.

### Example

Given these routes:

```typescript
router.get("/users/settings",   handlerA);  // static — Tier 1
router.get("/users/:id(\\d+)",  handlerB);  // constrained param — Tier 2
router.get("/users/:id",        handlerC);  // plain param — Tier 2
```

For a request to `/users/settings`, the static table matches immediately (Tier 1, `handlerA`).
For `/users/42`, the trie tests the constrained param first — `\d+` matches — so `handlerB` is used.
For `/users/john`, the constrained param does not match, so the plain param wins (`handlerC`).

---

## Tier 3 — Regex Fallback Matcher

Some routes cannot be placed into the trie. This happens when a trie node's slot is already occupied by a route with a different constraint of the same kind. In that case, the conflicting route is compiled into a regular expression and placed in the fallback matcher.

```typescript
// Occupies the constrained child slot with pattern [a-z]+
router.get("/files/:kind([a-z]+)/**", handlerA);

// Cannot occupy the same constrained child slot — falls back to regex
router.get("/files/:kind(\\d+)/**",   handlerB);
```

The regex fallback list is sorted by **specificity vector** so that more specific patterns are tested first. Routes with more static segments or more precise constraints rank higher.

---

## Route Specificity and Priority

Every route is assigned a specificity vector at compile time — an ordered list of per-segment scores. These scores are used to rank regex fallback routes and ensure the most specific pattern wins.

| Segment Kind | Specificity Score |
|---|---|
| Static literal | 4 |
| Constrained param (`:id(\d+)`) | 3 |
| Plain param (`:id`) | 2 |
| Single wildcard (`*`) | 1 |
| Greedy wildcard (`**`) | 0 |

Vectors are compared position by position. The first position where two routes differ determines the winner — a higher score wins. If vectors are equal in all compared positions, the longer vector (more segments) ranks higher.

### Example

| Route | Vector |
|---|---|
| `/users/:id(\\d+)/orders` | `[4, 3, 4]` |
| `/users/:id/orders` | `[4, 2, 4]` |
| `/users/:id/**` | `[4, 2, 0]` |

For a request to `/users/42/orders`, the constrained route `[4, 3, 4]` outranks the plain param route `[4, 2, 4]` at position 1 (index 1: 3 > 2).

---

## Optional Parameters — Compile-Time Expansion

When a route contains optional parameters, Voltis does not create a single route with conditional matching. Instead, it expands the route into multiple concrete variants at compile time — one for each possible combination of trailing optional segments included.

```typescript
// Registers: /users, /users/:id, /users/:id/:action
router.get("/users/:id?/:action?", handler);
```

Each variant is independently compiled into the appropriate tier (static table or trie). This means optional parameters add no overhead to match time — each variant is a fully resolved route.

Optional parameters **must form a trailing suffix**. A required segment cannot appear after an optional one:

```typescript
// Throws at compile time
router.get("/users/:id?/details", handler);
// Error: Optional route parameters must appear as a trailing suffix.
```

---

## Parameter Capture and Materialisation

Voltis captures route parameter values lazily during trie traversal, storing character offsets (spans) into the original path string rather than allocating strings immediately. The actual parameter strings are only sliced from the path when `context.request.params` is accessed.

For the regex fallback tier, capture groups extract raw string values directly from the regex match result. Because the same regex pattern may be shared by multiple HTTP methods with different parameter names, parameter names are resolved from the matched method's route record at access time rather than at match time.

The final `context.request.params` object is frozen to prevent mutation.

---

## Type-Safe Route Parameters

Voltis infers the shape of `context.request.params` directly from the route path string literal at the TypeScript type level. No decorators or manual type annotations are needed.

```typescript
router.get("/teams/:teamId/members/:memberId", (context) => {
    // TypeScript infers:
    // context.request.params: { teamId: string; memberId: string }
    const { teamId, memberId } = context.request.params;
});
```

Optional parameters are inferred as `string | undefined`:

```typescript
router.get("/articles/:slug?", (context) => {
    // context.request.params: { slug?: string }
    const slug = context.request.params.slug; // string | undefined
});
```

Constrained parameters are inferred as `string` — the constraint is a **runtime-only** check. TypeScript does not narrow the type based on the regex pattern.

```typescript
router.get("/orders/:id(\\d+)", (context) => {
    // context.request.params: { id: string }
    // The value is guaranteed to be numeric at runtime, but typed as string
    const id = context.request.params.id;
});
```

### Type Propagation Through Groups

Type inference propagates through route groups, meaning handlers inside a group receive the correctly composed parameter types without any manual typing:

```typescript
router.group("/teams/:teamId", (team) => {
    team.get("/members/:memberId", (context) => {
        // context.request.params: { teamId: string; memberId: string }
    });
});
```

---

## Route Buckets and Method Resolution

Internally, all routes sharing the same path are grouped into a **route bucket**. A bucket holds one route record slot per HTTP method (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`).

When a path match is found, Voltis looks up the correct slot from the bucket based on the request method. If no slot exists for that method, the router returns a `method-not-allowed` result.

The `Allow` header returned with a 405 response is precomputed at compile time from the method mask of each bucket, so it adds no per-request cost.

### HEAD and GET

Registering a `GET` handler automatically makes the path available for `HEAD` requests as well. The `GET` handler is invoked, but the response body is stripped before it is sent. You can override this by explicitly registering a `HEAD` handler for the same path.

---

## Duplicate Route Detection

Voltis detects duplicate route registrations at compile time and throws an error immediately rather than silently overwriting a handler.

If two routes are registered for the same method and same path, a `Duplicate route registration detected` error is thrown during `router.compile()`.

If two dynamic routes for the same method are structurally identical (same pattern shape), an `Ambiguous dynamic route registration detected` error is thrown.

---

## Trailing Slash Redirect

Voltis normalises all route paths to have no trailing slash. If an incoming request URL contains a trailing slash, the router issues a **308 Permanent Redirect** to the equivalent path without the trailing slash before any handler is invoked.

This redirect is generated at the routing layer, before method resolution. The destination URL preserves the original query string.

The destination is always a path on the app's own origin. A path that starts with two slashes matches no route (an empty segment never fills a parameter or starts a `**`), so `//evil.example/` answers `404`, never a redirect to `//evil.example`, which a browser would read as another site's address.

---

## Domain and Subdomain Routing

The `RouteGroupOptions` type exposes `domain` and `subdomain` fields for future domain-scoped routing. Registering routes with these fields set will throw an error in the current version:

```
Error: Domain and subdomain routing are planned but not yet implemented.
```

This feature is planned for a future release. When implemented, domain matching will be applied before method resolution so that domain-scoped and non-scoped routes can safely coexist.

---

## The Compilation Pipeline

The full compilation pipeline, in order:

1. **Pattern compilation** — Each route path is parsed into typed segments (static, param, constrained, wildcard, greedy). Optional segments are expanded into variants.
2. **Tier assignment** — Variants with all-static segments go into the static route table. Variants with dynamic segments are handed to the dynamic route compiler.
3. **Trie insertion** — The dynamic compiler walks each route variant and attempts to insert it into the trie. A route falls back to the regex tier if its required trie slot is already occupied by an incompatible constraint.
4. **Regex compilation** — Fallback routes are compiled into regular expressions and sorted by specificity vector.
5. **Bucket finalisation** — All route buckets are frozen and the `Allow` header strings are precomputed.

The result is three immutable structures — `StaticRouteTable`, `DynamicRouteMatcher`, and `RegexRouteMatcher` — that are used for every request dispatch with no further allocation.

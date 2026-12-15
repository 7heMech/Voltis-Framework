# Routing

Routing in Voltis maps incoming HTTP requests to handler functions. Routes are registered before the application boots, compiled into an optimised matching structure, and then used to dispatch every incoming request throughout the application lifecycle.

---

## Registering Routes

Voltis supports two ways to register routes: inside a userland module's `boot()` hook (recommended), or via the application-level `app.routes()` callback. Both receive the same `Router` instance and both must run before `app.boot()` finalises the routing table.

### Recommended: Inside a Module's `boot()` Hook

The preferred way to register routes is inside a userland module's `boot()` method. The framework auto-discovers `*Module.ts` files at startup and calls their lifecycle hooks with the service container. This keeps route registration colocated with the rest of the module's domain code (controllers, services, repositories) and scales naturally as your app grows.

```typescript
import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";
import { Router } from "voltis/http";

export class CalendarModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // No bindings of its own.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);

        router.get("/calendar", (context) => {
            return context.response.json({ events: [] });
        });
    }
}
```

See [Modules](./modules.md) for the full module lifecycle (register, boot, etc.).

### Alternative: `app.routes()` Callback

You can also register routes at the application level using `app.routes()`. This is convenient for small apps or routes that do not naturally belong to any single module.

```typescript
import { App } from "voltis/system";

const app = new App({ basePath: import.meta.dir });

app.routes((router) => {
    router.get("/hello", (context) => {
        return context.response.text("Hello, world!");
    });
});

await app.boot();
app.run();
```

Both approaches can be used together — `app.routes()` runs during the application's configuration phase, and module `boot()` hooks run afterwards during the kernel boot sequence. Either way, all routes must be registered before `app.boot()` compiles them.

An entry written as `boot()` then `run()` serves HTTP only, and runs no console command. Queue workers run through `bun voltis queue:work`, or through an entry that calls `app.runFromCommandLine()`, as a new app's `main.ts` does: each hands a worker's lease thread over before anything boots. A worker started from an entry that boots without doing so fails at its start, its lease thread refused with `LeaseThreadBootRefusedError` ([Workers](../queue/workers.md)).

---

## Route Handler Contract

Every route handler must return `context.response`. There are no exceptions: void returns, fresh `HttpResponse` returns, and other return shapes all throw at runtime. The same contract applies to controller actions — see [Controllers](./controllers.md).

### Returning A Response

`return context.response.json(...)` — every response method on `context.response` mutates the response and returns `this`, so this is both the shortest form and gives you a `Promise<HttpResponse>` compile-time coverage guarantee on every branch.

```typescript
router.get("/health", (context) => {
    return context.response.json({ status: "ok" });
});
```

### Responses With No Body

For handlers that genuinely have no response body — `DELETE` endpoints, fire-and-forget triggers, webhook acknowledgements — use `context.response.empty()`. It defaults to `204 No Content`; pass a status for anything else:

```typescript
router.delete("/users/:id", async (context) => {
    await deleteUser(context.request.params.id);
    return context.response.empty();          // 204 No Content (default)
});

router.post("/events/trigger", async (context) => {
    await enqueueBackgroundJob(context.request.body);
    return context.response.empty(200);       // 200 OK with no body
});
```

There is also a `noContent()` alias which is semantically identical to `empty()` (both produce a 204). `empty()` is the canonical name; `noContent()` is available when the semantic intent reads more clearly in context:

```typescript
return context.response.empty();      // canonical
return context.response.noContent();  // semantic alias — same result
```

### The Important Rule: No Void, No Fresh `HttpResponse`, No Hidden Mutations

Every handler must explicitly return `context.response`. The framework rejects every other shape:

```typescript
// ❌ Compile error — `Promise<HttpResponse>` requires every path to return.
router.get("/users/:id", (context) => {
    context.response.json({ id: context.request.params.id });
    // missing return
});

// ❌ Runtime error — handler returned a different HttpResponse instance.
router.get("/cached", () => {
    return new HttpResponse()
        .setHeader("X-Cache", "HIT")
        .json(cachedPayload);
});

// ✅ Correct — return context.response.
router.get("/cached", (context) => {
    return context.response
        .setHeader("X-Cache", "HIT")
        .json(cachedPayload);
});
```

Why the strict rule:

- **No hidden control flow.** The return is the only way to commit a response. There's no "the framework will use your mutations if you didn't return" rule to remember.
- **No double-send bugs.** Mutations that commit without a return can't silently overwrite each other.
- **No silent decorator loss.** Framework middleware (CORS, response timing, tracing) writes to `context.response` on the way out of the onion. Pinning handler returns to that single instance guarantees every decorator lands on the final response.

### What's *not* allowed

```typescript
// ❌ Compile-time error — handler returns a plain object, not HttpResponse.
router.get("/health", () => ({ status: "ok" }));

// ❌ Compile-time error — handler returns nothing (forgot a return).
router.get("/health", (context) => {
    context.response.json({ status: "ok" });
});
```

The runtime invoker guards against bypass paths — handlers cast through `unknown`, handlers typed as `any`, or hand-rolled `RouteHandler` references that skip the type check — with clear error messages naming the fix (`empty()` / `noContent()` for the no-body case, or `return context.response.X(...)` for the general case).

The same contract applies to controller actions — see [Controllers](./controllers.md).

---

## HTTP Methods

Voltis supports all standard HTTP methods. Each method has a corresponding registration method on the `Router`:

```typescript
app.routes((router) => {
    router.get("/articles",          handler);
    router.post("/articles",         handler);
    router.put("/articles/:id",      handler);
    router.patch("/articles/:id",    handler);
    router.delete("/articles/:id",   handler);
    router.head("/articles",         handler);
    router.options("/articles",      handler);
});
```

Each route method returns a `RouteDefinitionBuilder` so you can chain route-specific middleware methods such as `middleware()`, `afterMiddleware()`, and `withoutMiddleware()` (see [Middleware](./middleware.md)). If you do not need route-specific middleware, you can safely ignore the return value.

```typescript
router.get("/dashboard", handler)
    .middleware(HttpGroup.Web, HttpGroup.Auth)
    .afterMiddleware(ResponseLogMiddleware);
```

### HEAD Requests

You do not need to register a separate `HEAD` route for every `GET` route. If an incoming `HEAD` request matches a path that only has a `GET` handler registered, Voltis automatically resolves the `GET` handler but returns the response without a body. You can also register an explicit `HEAD` handler if you need custom behaviour for `HEAD` specifically.

---

## Route Handlers

A route handler is a function that receives a `context` object and returns `context.response`. See [Route Handler Contract](#route-handler-contract) above for the full semantics.

```typescript
// Illustrative — assumes a fetchUser() of your own, and a UserResource that shapes what the response sends
router.get('/users/:id', async (context) =>
{
    const user = await fetchUser(context.request.params.id);

    return context.response.json({ data: UserResource.make(user) });
});
```

What a handler sends is best shaped by a [resource](./http/resources.md), which names the fields the response carries, rather than by passing a loaded row or entity to `json()` as it is.

The plain-function handler type is:

```typescript
type RoutePlainHandler<RouteParams extends object = RouteParamValues> = (
    context: RouteContext<RouteParams>
) => HttpResponse | Promise<HttpResponse>;
```

`RouteContext` is a narrowed version of the full `Context` type where `context.request` is typed with your specific route parameter shape, giving you full TypeScript autocompletion on `context.request.params`.

---

## Route Parameters

Voltis supports several kinds of dynamic route segments. Each type is parsed at compile time and matched during request dispatch.

### Named Parameters

Named parameters capture a single path segment. They are prefixed with `:` and accessed via `context.request.params`:

```typescript
router.get("/users/:id", (context) => {
    const { id } = context.request.params;
    return context.response.json({ userId: id });
});
```

Route parameter names must start with a letter and contain only letters, numbers, and underscores.

TypeScript infers the parameter type automatically from the path literal:

```typescript
router.get("/teams/:teamId/members/:memberId", (context) => {
    // context.request.params is typed as { teamId: string; memberId: string }
    const { teamId, memberId } = context.request.params;
    return context.response.json({ teamId, memberId });
});
```

### Optional Parameters

A parameter can be made optional by appending `?` to its name. Optional parameters must form a trailing suffix — you cannot have a required segment after an optional one.

```typescript
// Matches: /articles, /articles/my-slug
router.get("/articles/:slug?", (context) => {
    const slug = context.request.params.slug; // string | undefined
    return context.response.json({ slug: slug ?? null });
});
```

Multiple optional parameters are allowed as a trailing group:

```typescript
// Matches: /users, /users/42, /users/42/edit
router.get("/users/:id?/:action?", (context) => {
    const { id, action } = context.request.params;
    return context.response.json({ id: id ?? null, action: action ?? null });
});
```

Each variant is compiled as a separate route internally, so `/users`, `/users/:id`, and `/users/:id/:action` are all matched independently.

**Invalid** — a required segment after an optional one will throw at compile time:

```typescript
// Throws: Optional route parameters must appear as a trailing suffix.
router.get("/users/:id?/details", handler);
```

### Constrained Parameters

A parameter can include an inline regular expression constraint. Voltis validates the segment value against the constraint at runtime — only requests where the segment matches the pattern will resolve to this route.

```typescript
// Only matches when :id is a number (e.g. /users/42, not /users/abc)
router.get("/users/:id(\\d+)", (context) => {
    const { id } = context.request.params;
    return context.response.json({ id });
});
```

The constraint pattern is written inside parentheses directly after the parameter name. The constraint is a regular expression fragment — you do not need anchors, as Voltis wraps it automatically.

```typescript
// Matches slugs like /articles/my-post-title
router.get("/articles/:slug([a-z0-9-]+)", (context) => {
    const { slug } = context.request.params;
    return context.response.json({ slug });
});
```

> **Constraints match the URL-encoded segment.** The pattern is tested against the raw, percent-encoded path segment (the form on the wire), not the decoded value — so an ASCII pattern like `\d+` or `[a-z0-9-]+` behaves exactly as written, while a pattern intended to allow reserved or non-ASCII characters must account for their `%XX` encoding. The value exposed on `context.request.params` is still decoded — see [Parameter Values Are URL-Decoded](#parameter-values-are-url-decoded).

> **Keep constraints simple.** A constraint is tested against request paths while the router looks for a route, before any middleware the route declares, so a visitor who is not signed in can send it any value. A pattern that can backtrack, such as one with a repetition inside a repetition (`(a+)+`) or alternatives that can match the same text, can take seconds on a segment of a few dozen characters built to make it fail slowly, and holds up the whole server while it runs. Write a constraint as a character class with one repetition, as `\d+` and `[a-z0-9-]+` are, and check anything more involved in the handler with [request validation](../validation/rules.md#regex), where a length limit can refuse a long value before a pattern sees it. The patterns Voltis builds around your constraints take time linear in the path's length.

> **Static routes take priority.** A static path like `/users/settings` will always win over `/users/:id` or `/users/:id(\d+)`, regardless of registration order.

> **An empty segment matches no parameter.** Two slashes in a row make an empty segment, and no parameter, constrained parameter or wildcard ever takes one: `/users//edit` does not match `/users/:id/edit`, so a handler never receives an empty value, and the request answers `404`. The same holds for a path that starts with two slashes, such as `//orders`.

### Single Wildcard

The `*` wildcard matches exactly one path segment, regardless of its value. The captured value is available as `context.request.params.wildcard`.

```typescript
// Matches /files/report.pdf, /files/image.png — but not /files/a/b
router.get("/files/*", (context) => {
    const { wildcard } = context.request.params;
    return context.response.json({ wildcard });
});
```

Only one `*` wildcard is permitted per route pattern.

### Greedy Wildcard

The `**` greedy wildcard matches the rest of the path from that segment onwards, including nested slashes. The captured value is available as `context.request.params.greedyWildcard`.

```typescript
// Matches /files/a, /files/a/b/c/d, /files/docs/2025/report.pdf
router.get("/files/**", (context) => {
    const filePath = context.request.params.greedyWildcard;
    return context.response.json({ path: filePath });
});
```

The greedy wildcard must be the **last segment** of the route pattern. Only one `**` is permitted per route pattern.

When the path ends immediately before the `**` segment (e.g. `/files` matching `/files/**`), the `greedyWildcard` value is an empty string.

A `**` never starts on an empty segment, so `/files//etc` does not match `/files/**`. Once it has started, it takes the rest of the path as it is: `/files/a//b` gives `a//b`.

### Parameter Values Are URL-Decoded

Captured parameter values — named, wildcard, and greedy alike — are **URL-decoded** before they reach `context.request.params`, so your handler sees the logical value, not the percent-encoded wire form:

```typescript
// Request: GET /users/Jos%C3%A9
router.get("/users/:id", (context) => {
    const id = context.request.params.id; // "José", not "Jos%C3%A9"
    return context.response.json({ id });
});
```

A greedy `**` capture decodes its `%XX` escapes while leaving the real slashes that separate its segments intact.

Values are decoded **exactly once** — do not call `decodeURIComponent` on them again. A double-encoded `%252F` arrives as the literal text `"%2F"`, never a real `/`; re-decoding it yourself would turn it back into a slash (the classic double-decoding footgun).

Two boundaries are enforced before a value reaches your handler, so dangerous input never gets there — security by default, not a warning to remember:

- **Malformed encoding** — a raw value that is not valid percent-encoded UTF-8 (a lone `%`, `%ZZ`, a truncated escape, an invalid byte sequence) is rejected with a **`400 Bad Request`** (`MalformedRouteParameterException`), never silently repaired to `U+FFFD` or surfaced as an opaque `500`.
- **Unsafe characters** — an **encoded path separator** (`%2F` → `/`, `%5C` → `\`) or a **control character** (`%00` NUL, `%0A` newline, …) is rejected with a **`400`** (`UnsafeRouteParameterException`). A decoded slash is the classic path-traversal / sink-confusion vector (`..%2F..%2Fetc%2Fpasswd` → `../../etc/passwd`), so it is refused at the boundary — the same secure default as Apache / Tomcat / nginx. Literal `..` segments are already collapsed by URL normalisation, so this closes the traversal vector that survives it.

#### Allowing encoded slashes (the escape hatch)

A route that genuinely needs slash-bearing parameter values (e.g. an opaque hierarchical key) opts in with `.allowEncodedSlashes()` — or the `allowEncodedSlashes` group option for a whole group:

```typescript
// Now /cache/a%2Fb resolves with params.key === "a/b"
router.get("/cache/:key", CacheController.show).allowEncodedSlashes();

router.group({ prefix: "/proxy", allowEncodedSlashes: true }, (group) => {
    group.get("/:target", ProxyController.forward);
});
```

The opt-in is deliberately narrow: it permits encoded **slashes** only — control characters are *always* rejected, with no opt-in. Prefer the per-route method over the group option so the exception stays as small as the need, and treat an opted-in value as untrusted at any filesystem or URL sink.

---

## Route Groups

Route groups let you apply a shared prefix and other options to a set of routes. Groups are defined using `router.group()` and can be nested.

### Prefix Groups

The simplest form of a group is a path prefix:

```typescript
router.group("/admin", (group) => {
    group.get("/dashboard", (context) => {
        return context.response.json({ page: "dashboard" });
    });

    group.get("/users", (context) => {
        return context.response.json({ page: "users" });
    });
});
```

This registers `/admin/dashboard` and `/admin/users`.

### Nested Groups

Groups can be nested to compose prefixes:

```typescript
router.group("/api", (api) => {
    api.group("/v1", (v1) => {
        v1.get("/users", handler);      // /api/v1/users
        v1.post("/users", handler);     // /api/v1/users
    });

    api.group("/v2", (v2) => {
        v2.get("/users", handler);      // /api/v2/users
    });
});
```

### Group Root Route

To register a route at the group prefix itself, pass `"/"` as the path. Voltis resolves `"/"` against the group prefix and returns the prefix as the final path:

```typescript
router.group("/admin", (group) => {
    group.get("/", handler);        // /admin
    group.get("/dashboard", handler); // /admin/dashboard
});
```

This works at any nesting depth:

```typescript
router.group("/api", (api) => {
    api.group("/v1", (v1) => {
        v1.get("/", handler);           // /api/v1
        v1.get("/users", handler);      // /api/v1/users
    });
});
```

### Groups with Options

Instead of a plain string prefix, you can pass a `RouteGroupOptions` object for more control:

```typescript
router.group({ prefix: "/admin", name: "admin" }, (group) => {
    group.get("/users", handler);
});
```

The available options are:

| Option | Type | Description |
|---|---|---|
| `prefix` | `string` | Path prefix applied to all routes in the group |
| `name` | `string` | Name prefix for route naming (concatenated with `.` for nested groups) |
| `middleware` | `readonly MiddlewareRouteReference[]` | Middleware run for every route in the group, groups such as `HttpGroup.Web` included, accumulated down nested groups (see [Group Middleware](#group-middleware) and [Middleware Groups and Aliases](./middleware-groups.md)) |
| `produces` | `readonly string[]` | Producible media types inherited by every route in the group (see [Producible media types](#producible-media-types-and-the-406-gate)) |
| `maxBodySize` | `number` | The request-body limit in bytes for every route in the group, over the global `http.maxBodySize`; a nested group or a route's own `.maxBodySize(...)` overrides it ([Request size limits](./http/request-size-limits.md)) |
| `allowEncodedSlashes` | `boolean` | Allows `%2F` and `%5C` in the group's parameter values, which are refused by default; prefer a route's own `.allowEncodedSlashes()` |
| `domain` | `string` | Domain constraint (planned — see below) |
| `subdomain` | `string` | Subdomain constraint (planned — see below) |

### Group Middleware

Route groups can also apply middleware inside the group callback:

```typescript
router.group("/admin", (group) => {
    group.middleware(HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware);
    group.afterMiddleware(AdminAuditMiddleware);

    group.get("/users", handler);
    group.get("/settings", handler);
});
```

Group middleware is inherited by child routes and nested groups. See [Middleware](./middleware.md) for the full middleware API, exclusions, and ordering rules.

### Domain and Subdomain Routing

Route groups support `domain` and `subdomain` options in the API, but domain-scoped routing is **not yet implemented** in this version of Voltis. Attempting to register routes with a `domain` or `subdomain` set will throw an error at compile time.

```typescript
// TODO: Domain and subdomain routing — planned, not yet implemented.
router.group({ prefix: "/", domain: "api.example.com" }, (group) => {
    group.get("/status", handler);
});
```

---

## Named Routes

Give a route a name with `.name(...)` so you can generate a URL to it — or check which route matched — without hardcoding its path. Names are the lookup keys for [URL generation](./url-generation.md).

```typescript
router.get("/users/:id", UserController.show).name("users.show");
```

`.name(...)` chains on the route builder alongside `.middleware(...)` and friends, and is order-independent — `.middleware(RequireAdminMiddleware).name("users.show")` and `.name("users.show").middleware(RequireAdminMiddleware)` are equivalent. Like all builder methods, it must be called before the router compiles.

### Group Name Prefixes

The `name` option on a route group is prepended (with a `.` separator) to every route name inside it, and accumulates down nested groups:

```typescript
router.group({ prefix: "/admin", name: "admin" }, (admin) => {
    admin.group({ prefix: "/users", name: "users" }, (users) => {
        users.get("/:id", handler).name("show");   // resolved name: admin.users.show
    });
});
```

A group `name` prefix alone does **not** name a route — only routes given their own `.name(...)` are addressable. A route inside a named group that has no `.name(...)` of its own is unreachable by name.

### Naming Rules

A route name is one or more dot-separated segments, each matching `[A-Za-z0-9_-]+` (letters, digits, underscores, hyphens). Spaces, other punctuation, an empty name, and an empty segment (a leading, trailing, or doubled dot) are rejected with `InvalidRouteNameError` at registration — so a malformed name fails loud at boot rather than silently becoming a key nothing can address.

```typescript
router.get("/x", handler).name("users.show");   // ok
router.get("/y", handler).name("users..show");  // throws InvalidRouteNameError (empty segment)
router.get("/z", handler).name("users show");   // throws InvalidRouteNameError (space)
```

### Inspecting the Matched Route

Inside a handler or middleware, the matched route's resolved name is on `request.route`:

```typescript
const name = context.request.route?.name;   // "users.show", or null for an unnamed route
```

`request.routeIs(...patterns)` tests that name against one or more glob patterns, where `*` matches any sequence of characters (including the `.` separator):

```typescript
context.request.routeIs("users.*");               // true for users.show, users.index, ...
context.request.routeIs("admin.*", "billing.*");  // true if the name matches either pattern
```

`routeIs(...)` returns `false` for an unnamed matched route and before any route has matched.

Generating URLs from these names — `route("users.show", { id })`, signed links, redirects — is covered in [URL generation](./url-generation.md).

---

## Route Compilation

Before the application starts serving requests, all registered routes are compiled into an optimised matching structure. This happens automatically when you call `app.boot()`.

> **Important:** `app.boot()` is asynchronous. Always `await` it before calling `app.run()`. Calling `app.run()` before `boot()` has resolved throws `Cannot run the application before booting it.`

```typescript
// Correct — await boot before run
try
{
    await app.boot();
    app.run();
}
catch
{
    process.exit(1);
}
```

Once compiled, no new routes can be registered. Attempting to add a route after compilation will throw:

```
Error: Cannot register routes after the router has been compiled.
```

Similarly, routes must be registered before `app.boot()` is called. Attempting to call `app.routes()` after boot will throw:

```
Error: Cannot register routes after the application has booted.
```

The compiled router separates routes into three internal structures — a static hash table, a dynamic trie, and a regex fallback — for optimal performance at request time. See [Advanced Routing](./advanced-routing.md) for details on how this works.

---

## Trailing Slash Handling

Voltis normalises route paths by stripping trailing slashes at both registration and dispatch time. If an incoming request URL contains a trailing slash (e.g. `/users/42/`), Voltis automatically issues a **308 Permanent Redirect** to the canonical path without the trailing slash (`/users/42`).

This redirect is applied transparently — your route handlers receive only normalised paths.

The redirect always stays on the app's own origin. A path that starts with two slashes, such as `//evil.example/`, matches no route, so it answers `404` rather than a redirect: otherwise its `Location` would be `//evil.example`, which a browser reads as another site's address. The `Location` is also built through the same guard as every other redirect Voltis makes.

---

## Method Not Allowed

If an incoming request path matches a registered route but the HTTP method does not match any handler for that path, Voltis returns a **405 Method Not Allowed** response. The response includes an `Allow` header listing all HTTP methods registered for that path.

For example, if you have a `GET /users` and a `POST /users` route registered, and a `DELETE /users` request arrives, the response will include:

```
Allow: GET, HEAD, POST, OPTIONS
```

`HEAD` is automatically included in the `Allow` header whenever a `GET` handler is registered. `OPTIONS` is always included, because every routed path answers `OPTIONS` automatically (see [Automatic OPTIONS Responses](#automatic-options-responses) below).

---

## The Fallback Route

A fallback route answers a browser's request for a page when no route matched its path. A Vue single-page application uses it to answer every page address with its shell, so Vue can show the page, or its own not-found page:

```typescript
import { HttpGroup } from 'voltis/http';

router.group({ middleware: [HttpGroup.Web] }, (group) =>
{
    group.fallback(AppShellController.showNotFound);
});
```

```typescript
// shared/Interface/Controllers/AppShellController.ts — the handler
public async showNotFound(context: Context): Promise<HttpResponse>
{
    return context.response.view(AppShellView, { hasSession: context.hasSession() }, HttpStatus.NOT_FOUND);
}
```

The fallback answers a request only when all of these hold:

- no route's path matched it;
- its method is `GET` or `HEAD`;
- it asks for an HTML page: [`request.wantsHtml()`](./http/content-negotiation.md) is true, as it is for a browser opening an address.

Every other unmatched request is answered as it would be without a fallback. A script's `fetch()`, an image, a stylesheet and an API client get the `404`, as JSON when they ask for it. A path that has routes for other methods keeps its [`405`](#method-not-allowed), so the fallback never hides one.

**Where to register it.** `router.fallback(handler)` registers it with the global middleware alone. `group.fallback(handler)` gives it that group's middleware, which is how a page with no route of its own gets a session, so the shell can write the CSRF meta tag. A new app registers it with `router.fallback()`, outside every group, so its pages open with no database, and its browser client asks `/data/csrf-token` for the token instead ([Pages and routing — The session in the shell](../frontend/pages-and-routing.md#the-session-in-the-shell)). The group may set middleware only: one with a prefix, a domain or a subdomain throws `ScopedFallbackRouteError`, since the fallback answers a page at any path and the group could not narrow it.

**What it is, and is not:**

- **One per application.** A second `fallback()` call, on the router or a group, throws `DuplicateFallbackRouteError`.
- **Not a route.** It has no path, no name and no URL to build, nothing to chain on (`fallback()` returns nothing), and it is left out of the route count the boot logs.
- **No matched route.** The request it answers has `request.route` set to `null` and no parameters.
- **Its status is the handler's own.** Answer `404` for an address that is not a page, so crawlers and monitoring read it as missing.
- **Its response carries `Vary: Accept`,** since the same URL answers a page request with the fallback and any other request with the `404`.

A [public file](./http/static-files.md) is answered before routing, so the fallback never answers a path that names a file in `public/`. In development a request the fallback answered may have the public folder looked at again for a file added since the server started, as an unmatched request does.

How a Vue app uses it, beside a server route for each of its pages, is on [Pages and routing](../frontend/pages-and-routing.md).

---

## Automatic OPTIONS Responses

Every routed path answers `OPTIONS` out of the box. When an `OPTIONS` request arrives for a path that has routes registered for other methods — and no explicit `OPTIONS` route of its own — Voltis responds with **204 No Content** and an `Allow` header listing the path's supported methods. No route registration or configuration is needed:

```typescript
router.get("/users", (context) => {
    return context.response.json({ users: [] });
});

router.post("/users", (context) => {
    return context.response.json({ created: true });
});
```

```
OPTIONS /users

HTTP/1.1 204 No Content
Allow: GET, HEAD, POST, OPTIONS
```

The automatic response follows a few simple rules:

- **An explicit `OPTIONS` route always wins.** Registering `router.options("/users", handler)` dispatches to your handler like any other route — the automatic response only fires when no `OPTIONS` handler exists for the path.
- **Unknown paths are still a 404.** The automatic response describes registered paths; it never invents one.
- **CORS preflights are handled by the CORS layer instead.** A browser preflight (`OPTIONS` + `Origin` + `Access-Control-Request-Method`) is answered by the [CORS](./http/cors.md) machinery, with its own headers and validation — the automatic response only covers plain, non-preflight `OPTIONS` requests. When a plain `OPTIONS` request carries an allowed `Origin`, the simple CORS response headers are still applied to the 204.
- **Global middleware still runs.** Like the 404 and 405 paths, the automatic response passes through the global middleware stack; per-route middleware does not run, since no route matched.

---

## Producible Media Types and the 406 Gate

A route can declare the media types it is able to produce with `.produces(...)`. When a route declares producible types, the kernel **gates** the request against the client's `Accept` header: if the client's explicit `Accept` matches none of the declared types, the request is rejected with **406 Not Acceptable** before the handler runs.

```typescript
// Illustrative — assumes a router and a route handler of your own
import { MediaType } from "voltis/http";

// JSON-only endpoint. A browser sending `Accept: text/html` gets a 406 and the
// handler never executes; an `Accept: application/json` client — or one with no
// preference — passes through.
router.get("/api/articles", handler)
    .produces(MediaType.Json);
```

`.produces()` chains on the route builder alongside `middleware()` and friends, and accepts any number of media types:

```typescript
router.get("/reports/:id", handler)
    .produces(MediaType.Json, MediaType.Xml);
```

> **XML has two media-type spellings.** `.produces(...)` takes media types literally, so `MediaType.Xml` (`application/xml`) alone does **not** admit a `text/xml` client. If your route serves both, list both — `.produces(MediaType.Xml, MediaType.XmlText)`. (The `respondTo` `xml` branch unions them for you; the gate stays literal because it is your explicit declaration of what the route emits.)

### The gate is opt-in and capability-based

- **No `.produces()` means no gate.** A route that does not declare producible types returns whatever the handler produces, regardless of `Accept` — the backwards-compatible default for simple JSON APIs.
- **Indifferent clients always pass.** A client that sends `*/*` or no `Accept` header is never rejected.
- **The gate checks declared capability, not handler output.** `.produces(MediaType.Json, MediaType.Html)` lets a `text/html` client through even if the handler only ever returns JSON. Use `.produces(MediaType.Json)` alone for a strict "JSON-only, reject anyone who can't take JSON" endpoint, and pair `.produces(...)` with [`respondTo`](./http/content-negotiation.md#responding-in-multiple-formats-respondto) when the handler genuinely serves every declared type.

The gate runs after global middleware (so CORS headers are already applied) and before the route's own middleware and handler. The resulting `406` is rendered through the standard exception pipeline — JSON for API clients, an HTML page for browsers (see [Negotiated error responses](./http/content-negotiation.md#negotiated-error-responses)).

### Group Inheritance

`.produces()` is inherited by route groups, so an entire API surface can declare its producible types once — either inside the group callback or via the `produces` option:

```typescript
// Method form — like group.middleware(...)
router.group("/api", (api) => {
    api.produces(MediaType.Json);

    api.get("/articles", handler);   // gated to application/json
    api.get("/authors", handler);    // gated to application/json
});

// Options form
router.group({ prefix: "/api", produces: [MediaType.Json] }, (api) => {
    api.get("/articles", handler);
});
```

Group declarations **accumulate** down nested groups (a child group adds to its parent's list, mirroring middleware inheritance), and a route's own `.produces()` combines with whatever it inherited. A `.produces()` call on a single route is **isolated to that route** — it never leaks to sibling routes in the same group.

See [Content Negotiation](./http/content-negotiation.md) for the full negotiation toolkit this gate is part of — `respondTo`, `wantsJson()`, and the `Accept`-header engine.

---

## Full Example

The example below uses `app.routes()` for compactness, but the same registration calls work unchanged inside a Module's `boot()` hook (see [Registering Routes](#registering-routes)).

```typescript
// Illustrative — assumes route handlers handleUserList, handleUserCreate and handleUserDelete of your own
import { App } from "voltis/system";

const app = new App({ basePath: import.meta.dir });

app.routes((router) => {
    // Static routes
    router.get("/", (context) => {
        return context.response.html("<h1>Welcome to Voltis</h1>");
    });

    // Named parameters with TypeScript inference
    router.get("/users/:id", (context) => {
        return context.response.json({ userId: context.request.params.id });
    });

    // Constrained parameter — only matches numeric IDs
    router.get("/orders/:id(\\d+)", (context) => {
        return context.response.json({ orderId: context.request.params.id });
    });

    // Optional parameter
    router.get("/articles/:slug?", (context) => {
        return context.response.json({ slug: context.request.params.slug ?? null });
    });

    // Greedy wildcard — captures the full file path
    router.get("/storage/**", (context) => {
        return context.response.json({ file: context.request.params.greedyWildcard });
    });

    // Route group with shared prefix
    router.group("/admin", (admin) => {
        admin.get("/dashboard", (context) => {
            return context.response.json({ page: "dashboard" });
        });

        admin.group("/users", (users) => {
            users.get("/",       handleUserList);
            users.post("/",      handleUserCreate);
            users.delete("/:id", handleUserDelete);
        });
    });
});

await app.boot();
app.run();
```

---

## Related

- [Advanced Routing](./advanced-routing.md) — how the compiled router matches: the static table, dynamic trie, regex fallback, and route specificity.
- [URL generation](./url-generation.md) — building URLs from the route names declared here (`route(...)`, `action(...)`, and the fluent `Uri`).
- [Signed URLs](./signed-urls.md) — naming a route is the prerequisite for `signedRoute(...)` tamper-proof links.
- [Redirects](./redirects.md) — `context.redirect.route(...)` redirects to a named route.
- [Middleware](./middleware.md) — `.middleware(...)` on routes and groups, ordering, and exclusions.
- [Controllers](./controllers.md) — controller action references as route handlers, and the action-based URL generation they enable.
- [Static files](./http/static-files.md) — `public/`, answered before routing, so a file wins over a route of the same path.
- [Pages and routing](../frontend/pages-and-routing.md) — how a Vue application uses a route for each page and the fallback route for every other address.
- [Workers](../queue/workers.md) — the entry file a queue worker's lease thread starts from, which an entry written by hand must allow for.

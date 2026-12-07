# Middleware Groups and Aliases

Middleware groups and aliases let you name and reuse sets of middleware across your application without repeating class references everywhere.

- **A group** bundles multiple middleware references under one typed key. Applying the group applies every middleware in it.
- **An alias** maps a single typed key to a single middleware class. It is a shorthand so you do not have to import the concrete class everywhere it is used.

Both are resolved to flat, concrete middleware references during route compilation. At runtime, no string keys exist — only middleware classes and instances.

---

## Why Typed Keys

Voltis groups and aliases use branded TypeScript types (`MiddlewareGroupKey`, `MiddlewareAliasKey`) instead of plain strings. This means:

- passing an unregistered string is a type error, not a silent runtime bug
- renaming a key is a refactor the compiler can help with
- your route files import the key constant instead of duplicating a raw string

```typescript
// Type error — plain strings are not accepted
router.group({ middleware: ['web'] }, callback);

// Correct — use the typed key constant
router.group({ middleware: [HttpGroup.Web] }, callback);
```

---

## Defining Your Keys

Define group and alias key constants using the helpers exported from `voltis/http`.

### Middleware group keys

```typescript
// modules/Calendar/Interface/Middleware/CalendarMiddlewareGroups.ts
import { defineMiddlewareGroups } from 'voltis/http';

export const CalendarMiddlewareGroup = defineMiddlewareGroups(
    'CalendarAdmin',
    'CalendarPremium',
);
```

Each property on the returned object is a `MiddlewareGroupKey` branded string constant. Use the property value — `CalendarMiddlewareGroup.CalendarAdmin` — everywhere you need to reference that group.

### Middleware alias keys

```typescript
// modules/Calendar/Interface/Middleware/CalendarMiddlewareAliases.ts
import { defineMiddlewareAliases } from 'voltis/http';

export const CalendarMiddlewareAlias = defineMiddlewareAliases(
    'CalendarAuth',
    'CalendarThrottle',
);
```

Each property on the returned object is a `MiddlewareAliasKey` branded string constant.

### Naming convention

Place key definition files in your module's `Interface/Middleware/` directory. Name them:

- `<Module>MiddlewareGroups.ts` for group keys
- `<Module>MiddlewareAliases.ts` for alias keys

---

## The `middleware()` Module Hook

Keys are registered in the `middleware()` hook on your module class. This hook runs during the middleware registration phase of application boot, before routes are compiled.

The hook receives a `MiddlewareRegistrationContext` which exposes two registrars:

- `group` — registers group definitions
- `alias` — registers alias definitions

```typescript
import { Module } from 'voltis/system';
import type { MiddlewareRegistrationContext } from 'voltis/http';

export class CalendarModule extends Module
{
    public override middleware({ group, alias }: MiddlewareRegistrationContext): void
    {
        group.add(CalendarMiddlewareGroup.CalendarAdmin,   [CalendarAdminMiddleware]);
        group.add(CalendarMiddlewareGroup.CalendarPremium, [CalendarPremiumMiddleware]);

        alias.add(CalendarMiddlewareAlias.CalendarAuth,     CalendarAuthMiddleware);
        alias.add(CalendarMiddlewareAlias.CalendarThrottle, CalendarThrottleMiddleware);
    }
}
```

### `group.add(key, middlewareReferences)`

Registers a group definition. The second argument is an array of `MiddlewareRouteReference` values — these can be concrete middleware classes, instances, other group keys, or alias keys. This is what enables group composition.

### `alias.add(key, middlewareReference)`

Registers an alias definition. The second argument is a single middleware class or instance.

---

## HttpGroup — Framework Built-in Groups

Voltis ships three built-in group keys under `HttpGroup`:

| Key | Intended use |
|-----|-------------|
| `HttpGroup.Web` | Browser-facing routes — the shipped shared module starts the [session](../session/index.md) here (`SessionMiddleware`), checks every request that would change something for the session's [CSRF token](../session/csrf.md) (`VerifyCsrfTokenMiddleware`), both from `voltis/session`, and then loads the [signed-in user](../auth/protecting-routes.md) (`LoadAuthenticatedUserMiddleware`, from `voltis/auth`), so every route in it can read `context.user` |
| `HttpGroup.Api` | Routes another program calls, with no session and so no CSRF check. The shipped shared module registers it with nothing in it, for an app to add its own middleware to. Voltis's own API layer, with API tokens, is [not here yet](../auth/not-here-yet.md) |
| `HttpGroup.Auth` | Routes that need a signed-in user — the shipped shared module puts `RequireAuthenticatedUserMiddleware` here, which refuses a visitor who is not signed in and does nothing else. It goes beside the web group, never in its place: `[HttpGroup.Web, HttpGroup.Auth]` |

Import `HttpGroup` from `voltis/http`:

```typescript
import { HttpGroup } from 'voltis/http';
```

### Ownership rule

`HttpGroup` keys must be registered in your application's shared module only. They are framework-reserved names and may only be registered once across the entire application.

```typescript
// shared/SharedModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { LoadAuthenticatedUserMiddleware, RequireAuthenticatedUserMiddleware } from 'voltis/auth';
import { SessionMiddleware, VerifyCsrfTokenMiddleware } from 'voltis/session';

export class SharedModule extends Module
{
    public register(_container: ServiceContainer): void
    {
    }

    public override middleware({ group }: MiddlewareRegistrationContext): void
    {
        // The session starts first, so every route in the group can read
        // context.session. The CSRF check comes after it, then the
        // signed-in user is loaded.
        group.add(HttpGroup.Web,  [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);

        // No session, and so no CSRF check. It holds nothing yet.
        group.add(HttpGroup.Api,  []);

        // Refuses a visitor who is not signed in. It goes beside the web
        // group: [HttpGroup.Web, HttpGroup.Auth].
        group.add(HttpGroup.Auth, [RequireAuthenticatedUserMiddleware]);
    }
}
```

Feature modules consume `HttpGroup` keys on their routes but never re-register them.

### Why a protected route names both groups

The web group loads the signed-in user, and the auth group requires one. A route that needs a signed-in user names both, `[HttpGroup.Web, HttpGroup.Auth]`. The auth group on its own has no user to check, so it throws `AuthNotStartedError`, a `500`: a route whose web group was forgotten fails loudly rather than opening ([Protecting routes](../auth/protecting-routes.md)).

A route that keeps a session and can change something, without the CSRF check, is named in a warning on the `Session` channel as the server starts, since another site could send it with a visitor's session ([CSRF protection](../session/csrf.md#where-it-runs)).

### Middleware of your own for a whole group

To run a middleware of your own on every route of a group, write it as a class of your app's, and add it to the group in `shared/SharedModule.ts`'s `middleware()` hook, after the framework's:

```typescript
// shared/SharedModule.ts, in middleware()
group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware, RecordLastSeenMiddleware]);
```

A middleware placed after `LoadAuthenticatedUserMiddleware` can read `context.user`.

---

## Group Composition

A group's definition can include other group keys. When the key is applied to a route, Voltis recursively expands the nested group at compile time, producing a flat middleware list.

```typescript
// CalendarAdmin expands to: SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware, CalendarAdminMiddleware
group.add(CalendarMiddlewareGroup.CalendarAdmin, [
    HttpGroup.Web,           // includes everything in the Web group
    CalendarAdminMiddleware, // then adds calendar-specific admin middleware
]);
```

Circular group references are detected during compilation and will throw a clear error naming the cycle.

---

## Applying Groups and Aliases to Routes

Once registered, group and alias keys can be used anywhere middleware references are accepted.

### Via route group options

Pass a `middleware` array in the group options object. This is the most common approach for applying a shared stack to an entire route prefix:

```typescript
import { HttpGroup } from 'voltis/http';
import { CalendarMiddlewareAlias } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareAliases';

router.group({
    prefix: '/calendar',
    middleware: [HttpGroup.Web, CalendarMiddlewareAlias.CalendarAuth],
}, (group) =>
{
    group.get('/', CalendarController.index);
    group.get('/:id', CalendarController.show);
});
```

### Via the group callback

You can also register middleware inside the group callback using `group.middleware()`:

```typescript
router.group('/calendar', (group) =>
{
    group.middleware(HttpGroup.Web, CalendarMiddlewareAlias.CalendarAuth);

    group.get('/', CalendarController.index);
});
```

Both styles produce the same result. The options style is preferred when the prefix and middleware are tightly related and should read together at the callsite.

### Via individual route definitions

Keys can be applied to a single route using the fluent builder:

```typescript
router.get('/admin/dashboard', CalendarController.index)
    .middleware(HttpGroup.Web, HttpGroup.Auth, CalendarMiddlewareAlias.CalendarAuth);
```

---

## Excluding Groups and Aliases

`withoutMiddleware()` accepts group and alias keys in addition to concrete middleware classes. At compile time, Voltis expands the key to its full middleware list and excludes every middleware in that list from the route.

```typescript
router.group({
    prefix: '/calendar',
    middleware: [HttpGroup.Web, CalendarMiddlewareAlias.CalendarAuth],
}, (group) =>
{
    // This route excludes the CalendarAuth alias and inherits only HttpGroup.Web.
    group.get('/public', CalendarController.index)
        .withoutMiddleware(CalendarMiddlewareAlias.CalendarAuth);
});
```

Excluding a group key excludes every middleware that group resolves to:

```typescript
route.withoutMiddleware(HttpGroup.Web); // removes all Web group middleware from this route
```

---

## Compile-Time Expansion

All group and alias key references are expanded during `Router.compile()`. This is called automatically by the framework during boot. After compilation, every route definition holds only flat, concrete `MiddlewareReference` values.

This means:

- group and alias keys have zero runtime overhead per request
- unknown keys fail at compile time (during boot), not silently at request time
- circular group references are caught during boot, not at runtime

If you reference a key that was never registered, the framework throws a clear error during boot:

```
Unknown middleware group or alias "CalendarAdmin" referenced in route GET /api/calendar.
Ensure it is registered in a module's middleware() hook before routes are booted.
```

---

## Collision Detection

Each group and alias key may only be registered once across the entire application. If two modules attempt to register the same key, the framework throws during the middleware registration phase with both source file paths named:

```
Middleware group "CalendarAdmin" has already been registered and cannot be registered again.
  First registered in:     modules/Calendar/CalendarModule.ts
  Duplicate registered in: modules/Reporting/ReportingModule.ts
```

This applies to both group keys and alias keys, and also **across** both registries. A group key and an alias key must not share the same string value — since both are plain strings at runtime (the branded types are compile-time only), a shared string value cannot be disambiguated during route expansion and will cause the wrong registry to be consulted. Voltis detects this at registration time and throws a clear error so the conflict is caught at boot rather than silently misbehaving at request time.

---

## Scoping Rules

| Key type | Where to define | Where to register | Who may consume |
|----------|----------------|-------------------|-----------------|
| `HttpGroup.Web / Api / Auth` | Framework (`voltis/http`) | Shared module only | Any module |
| Module group key | `Interface/Middleware/<Module>MiddlewareGroups.ts` | Owning module's `middleware()` hook | Any module that imports the constant |
| Module alias key | `Interface/Middleware/<Module>MiddlewareAliases.ts` | Owning module's `middleware()` hook | Any module that imports the constant |

---

## Public API Summary

All the following are exported from `voltis/http`:

| Export | Kind | Purpose |
|--------|------|---------|
| `defineMiddlewareGroups(...keys)` | function | Create a typed group key constant |
| `defineMiddlewareAliases(...keys)` | function | Create a typed alias key constant |
| `HttpGroup` | constant | Framework-provided group keys: `Web`, `Api`, `Auth` |
| `MiddlewareGroupKey` | type | Branded string type for group keys |
| `MiddlewareAliasKey` | type | Branded string type for alias keys |
| `MiddlewareRouteReference` | type | Union of `MiddlewareReference \| MiddlewareGroupKey \| MiddlewareAliasKey` |
| `MiddlewareRegistrationContext` | type | Argument type for the `Module.middleware()` hook |

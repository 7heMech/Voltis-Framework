# Voltis Module Pattern Rules

When adding or expanding modules, follow these rules.

## Module organization
- Each module must have a clear purpose
- Each module should be self-contained as much as possible
- Each module may contain its own folders for enums, types, contracts, services, or subfeatures where appropriate
- Each module should include a `main.ts` only when it needs a public entry point for exports

## New feature placement
- Place new code in the most relevant existing module
- Do not create catch-all utility files
- Do not place code in `System` unless it is truly application-level or framework bootstrapping logic
- Do not place HTTP-specific logic outside the `Http` module
- Do not place server runtime logic outside the `Server` module

## Import rules
- Prefer importing through a module's public API when appropriate
- Avoid deep imports into internal files of another module unless there is a strong reason
- Keep dependencies flowing in a clean direction
- Lower-level modules should not depend unnecessarily on higher-level orchestration code

## File creation rules
- New files must have focused names that match their responsibility
- Avoid vague names like `Helper`, `Utils`, `Manager` unless the role is truly justified
- Prefer explicit names like `HttpKernel`, `HttpRequest`, `ServerManager`, `Application`

## Abstraction rules
- Add abstractions only when they solve a real framework need
- Do not introduce interfaces, base classes, or wrappers prematurely

## Existing examples
- `src/modules/Http` is the canonical location for HTTP-specific abstractions
- `src/modules/Server` is the canonical location for runtime server concerns
- `src/modules/System` is the canonical location for application bootstrapping and kernel orchestration

Follow these existing patterns when generating new framework code.

## Framework module DI pattern (`FrameworkModule`)

Framework-owned services that need to be injectable in userland (via constructor or method parameters, or explicit `container.resolve(...)` calls) must be registered through the **framework module pattern**, not via AST scan or userland binding methods.

### Rules

- Create a `*FrameworkModule.ts` file at the root of the framework module directory that exposes injectable services (e.g. `Database/DatabaseFrameworkModule.ts`).
- Extend `FrameworkModule` from `@voltis/modules/System/FrameworkModule` (internal import only — do not export from `main.ts`).
- Override `register(container: ServiceContainer)` and call exactly one of:
  - `container.registerFrameworkSingleton(Constructor, instance, 'TypeName')` — for pre-built singleton instances (already used for Router, ConfigRepository, etc.)
  - `container.registerFrameworkSingletonFactory(Constructor, factory, 'TypeName')` — for lazily constructed singletons
  - `container.registerFrameworkTransientFactory(Constructor, factory, 'TypeName')` — for new instance per resolve
  - `container.registerFrameworkRequestScopedFactory(Constructor, factory, 'TypeName')` — for one instance per HTTP request
- Factory callables receive a **`FactoryResolutionContext`** (import `FactoryResolutionContext` from `@voltis/modules/Container/Types/ServiceFactory` in framework modules, or from `voltis/container` in userland). Type the parameter explicitly (e.g. `context: FactoryResolutionContext`). It exposes `resolve`, the underlying `container`, and `requestScopedInstanceStore`. Do not name that parameter `container` — it is not a `ServiceContainer` (and would clash with the `register(container: ServiceContainer)` parameter name); use `context.resolve(...)` for dependencies, and `context.container` only when the full container API is required.
- **Always pass an explicit `typeName` string literal** matching the TypeScript class name as written in userland type annotations. Never rely on `constructor.name` for framework registrations — minifiers mangle it.
- Sub-folders within a module (e.g. `Database/QueryBuilder/`) do not get their own framework module files. All registrations for a top-level module live in a single `*FrameworkModule.ts`.
- Add an instance of the new `*FrameworkModule` to the `frameworkModules` array in `src/modules/System/FrameworkModules.ts`. `Application` imports that array and passes it to the kernel automatically — no changes to userland call sites or `Application` itself are needed.

### What not to do

- Do not scan framework source files with the AST compiler to generate a framework dependency map.
- Do not use `container.bind`, `container.singleton`, `container.bindFactory*` for framework-owned services — those methods are for userland bindings only and will throw if the type name collides with a framework-reserved name.
- Do not export `FrameworkFactoryRegistry` or `FrameworkModule` from any `main.ts` barrel — they are internal framework types.

### Example (for future Database module)

```typescript
// Database/DatabaseFrameworkModule.ts
import type { FactoryResolutionContext } from "@voltis/modules/Container/Types/ServiceFactory";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { QueryBuilder } from "@voltis/modules/Database/QueryBuilder";

export class DatabaseFrameworkModule extends FrameworkModule
{
    public register(container: ServiceContainer): void
    {
        container.registerFrameworkSingletonFactory(
            DatabaseConnection,
            async (context: FactoryResolutionContext) =>
                new DatabaseConnection(await context.resolve('ConfigRepository')),
            'DatabaseConnection'
        );

        container.registerFrameworkTransientFactory(
            QueryBuilder,
            async (context: FactoryResolutionContext) =>
                new QueryBuilder(await context.resolve(DatabaseConnection)),
            'QueryBuilder'
        );
    }
}
```

Then add the instance to `src/modules/System/FrameworkModules.ts`:

```typescript
// src/modules/System/FrameworkModules.ts
import { DatabaseFrameworkModule } from "@voltis/modules/Database/DatabaseFrameworkModule";

export const frameworkModules: readonly FrameworkModule[] = [
    new DatabaseFrameworkModule(),
];
```

`Application` imports this array and passes it to the kernel during boot. No changes to `Application`, `Kernel`, or any userland file are required.

## Public API Export Discipline

When updating a module `main.ts` public export file, only export symbols that are clearly intended for userland and are part of the deliberate public API (userland).

Do not export internal framework types, helper utilities, registrars, compiler internals, matcher internals, result objects, or type-level plumbing unless there is a strong and explicit user-facing need.

Before adding an export, check:
1. Is this something a framework user is expected to import directly?
2. Is this a stable public concept, not just an internal implementation detail?
3. Are framework internals already able to import it directly from its own file instead of through `main.ts`?

If the answer is no, do not export it from the module public API.

Prefer a minimal, intentional public surface.
Framework internals should not shape the public API by accident.
We want to be specific about which public facing API we expose to userland.

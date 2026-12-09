# Dependency Injection — Architecture

This page is for anyone touching the Voltis container internals, anyone writing or reviewing a `FrameworkModule.register()` body, and anyone whose mental model of "DI in TypeScript" was shaped by InversifyJS, tsyringe, typedi, or NestJS.

For the task-oriented "how do I bind / resolve / scope" reference, see [Service Container](../core-concepts/service-container.md). This page is the **why** and the **how it actually works under the hood** — the assumptions to revise before changing anything in `src/modules/Container/`.

---

## The one-paragraph summary

Voltis does dependency injection by walking your TypeScript source with the TypeScript Compiler API at boot time, extracting each class's constructor parameter types from its AST, and building a `Map<classKey, ClassMetadata>` that the resolver later consults to recursively inject dependencies. There are **no decorators**, **no `reflect-metadata` dependency**, **no runtime proxies**, and **no string-typed parameter lists**. The constructor's type annotations are themselves the binding declaration — Voltis sees them by reading source code, not by interrogating the runtime type system.

If you've used a JS DI container before, this is closer to Spring or .NET DI than to InversifyJS. Patterns from those decorator-based containers do not transfer cleanly.

---

## What's actually different

| Thing | Voltis | InversifyJS / tsyringe / typedi / NestJS |
|---|---|---|
| How a class declares its dependencies | TypeScript constructor parameter types, read by AST scan | `@inject(Token)` decorator + `reflect-metadata` runtime polyfill |
| When the dependency graph is built | Boot time (or pre-compiled at `voltis build`) | Lazily at first resolution, via `Reflect.getMetadata` |
| What primary key the registries use | Constructor reference identity (for classes) + string (for interface tokens) | Decorator-injected token strings / symbols |
| When binding errors surface | At boot, for every class reached from a class binding — before any request is served | At first resolution — typically mid-request |
| Runtime dependencies for DI itself | None in a bundle; run from source, the TypeScript compiler, which `voltis` itself depends on | `reflect-metadata` polyfill in production |
| Source-tree shape | Load-bearing when run from source (the scanner reads source files) | Irrelevant — decorators carry the metadata |

The trade-off Voltis makes: pay a one-time AST-scan cost at boot, in exchange for zero per-class boilerplate, no decorator library or metadata polyfill at runtime, full TypeScript types preserved in registrations, and a boot-time check of the dependency graph below every class binding, so a binding whose own dependencies are broken fails the boot rather than a request (which classes the check does not reach is under [Why this design](#why-this-design)).

---

## The two phases

### Phase 1 — Build the dependency map

Lives in `src/modules/Container/MapCompilation/`. The flow:

1. `SourceFileDiscoverer` finds every `.ts` file under the scan roots (`modules/` and `shared/` in a userland app).
2. `SourceFileParser` produces a `ts.SourceFile` AST per file.
3. `ClassDefinitionExtractor` walks each AST looking for `ts.ClassDeclaration` nodes (must be exported — see "minification safety" below).
4. `ConstructorParameterExtractor` reads the constructor's parameter list directly off the AST: parameter names, type annotation names, optionality, primitive-vs-class.
5. `TypeReferenceNormaliser` resolves the type references through the file's imports — `Repository` in the AST might actually mean `@modules/Calendar/.../EventRepository` after import resolution.
6. `DependencyMapBuilder` assembles a `Map<classKey, ClassMetadata>` where `ClassMetadata` is:

    ```ts
    type ClassMetadata = {
        readonly className: string;
        readonly classKey: string;                                  // fully-qualified key
        readonly filePath: string;
        readonly exportKind: "named" | "default" | "none";
        readonly registryNamedExportIdentifier: string;
        readonly constructorParameters: readonly ParameterMetadata[];
        readonly methodParameters: ReadonlyMap<string, readonly ParameterMetadata[]>;
    };

    type ParameterMetadata = {
        readonly name: string;
        readonly declaredTypeName: string | null;
        readonly dependencyKey: string | null;
        readonly isOptional: boolean;
        readonly isPrimitive: boolean;
    };
    ```

Run from source, in development or in production, this scan happens at boot. In a bundle (after `voltis build`), the map is **pre-compiled into a static `CompiledClassRegistry`** that's bundled with the application — no runtime AST scan, no TypeScript compiler dependency in the deployed bundle.

### Phase 2 — Resolve through the map

Lives in `DependencyResolver.ts`. When something asks the container to resolve `EncryptionManager`:

1. `resolveToken(token)` dispatches on token shape (string → `BindingRegistry`; constructor → `resolveConstructorToken`).
2. `resolveConstructorToken` walks **four** registries in this exact order:

    ```
    FrameworkInstanceRegistry      → pre-built singletons (HashManager, EncryptionManager, Logger, …)
    FrameworkFactoryRegistrationBook → framework factories (the lazy DatabaseConnection, request-scoped services, …)
    BindingRegistry                → userland container.bind(Interface, Concrete) calls
    Dependency map fallback         → AST-driven recursive instantiation
    ```

3. The first registry that owns the token returns its value. For framework singletons that means a `Map.get` lookup of a pre-built instance — **no `new` is ever called by the container for them**.

4. If we reach the dependency-map fallback, `resolveConstructorArguments(classMetadata, …)` iterates `classMetadata.constructorParameters` and recursively resolves each one before calling `new constructor(...args)`. The args come from the AST-extracted metadata, not from any runtime type-system introspection.

---

## The four resolution paths in detail

Knowing which path a given service takes is the difference between debugging a "missing binding" error and chasing the wrong file.

### 1. `FrameworkInstanceRegistry` — pre-built singletons

Used by every framework module that constructs its service eagerly in `register()`:

```ts
// HashingFrameworkModule.register()
const manager = new HashManager(hashingConfig, drivers);
setGlobalHashManager(manager);
container.registerFrameworkSingleton(HashManager, manager, "HashManager");
//                                  ^constructor   ^instance ^typeName (for minification)
```

`HashManager` here is purely a Map key. The container never calls `new HashManager(...)`. `container.resolve(HashManager)` is a `Map.get(HashManager) → instance` lookup.

### 2. `FrameworkFactoryRegistrationBook` — framework factories

Used when a framework service needs to be constructed lazily or per-request.
The Database module's registration of the default connection is the shipped
example — lazy, so an app with `default: null` only fails at resolve time,
never at register time:

```ts
container.registerFrameworkSingletonFactory(
    DatabaseConnection,
    () => databaseManager.connection(),
    "DatabaseConnection"
);
```

The constructor reference is still a Map key. The container holds the factory closure and runs it on first resolution. `new` happens inside the factory, never via the container directly.

### 3. `BindingRegistry` — userland `container.bind(...)` calls

Used by userland modules to bind a contract — an interface in the module's `Application/Contracts/` — to the concrete class that implements it. The binding lives in the module's service provider, its composition root:

```ts
// Illustrative — the example app's CalendarServiceProvider.register()
public register(container: ServiceContainer): void
{
    container.bind('CalendarEventRepositoryInterface', CalendarEventRepository);
}
```

The contract's name, `'CalendarEventRepositoryInterface'`, is the token: TypeScript erases interfaces, so the binding names the contract as a string, and a constructor parameter typed to the contract resolves through it — the resolver looks the parameter's declared type name up among the string tokens. On resolution, the binding's `implementation` field (`CalendarEventRepository`, the concrete class) is fed to the dependency map for instantiation. A class token — `container.bind(AbstractBase, ConcreteImpl)` — lands in the same registry, keyed by the constructor reference. See [Service Providers](../core-concepts/service-providers.md) for where the bindings go.

### 4. Dependency-map fallback — AST-driven recursive instantiation

Used when a class wasn't explicitly registered anywhere but the AST scan saw it. The resolver looks up `ClassMetadata` by class key, recursively resolves each declared parameter, and calls `new Constructor(...resolvedArgs)`. This is the **only** path where the container itself ever invokes `new`.

---

## The global-accessor escape hatch (`GlobalServiceSlot`)

One access surface deliberately sits *outside* the four paths: the global accessors behind `config()`, `log()`, `app()` and the static facades (`Hash.*`, `Lockbox.*`, `Clock.*`). They exist for consumers with **no DI wiring path** — free functions and static classes that nothing wired ever constructs with the dependency to hand — and they are an escape hatch, never a default way to reach a service. If the consumer is wired (or constructed by something wired), thread the dependency instead.

The shared primitive is `GlobalServiceSlot` (`src/modules/Container/GlobalSlots/GlobalServiceSlot.ts`, exported from `voltis/container`). Each module's `Global<X>Accessor.ts` wraps a module-private slot instance behind `set/get/has/resetGlobal<X>` functions:

- **State lives on `globalThis` under `Symbol.for(slotKey)`, never in a module-scoped variable.** The framework bundle and dynamically-imported userland files (e.g. `config/*.ts`) can each carry their own physical copy of a framework module; the engine-registry-keyed symbol collapses every copy onto one slot. The full rationale lives in `GlobalServiceSlot`'s own docblock — the one place it is documented.
- **Reading an unbound slot fails loud** with `GlobalServiceNotBoundError`, whose message names the consumer-facing surface (its `serviceLabel`) and the boot precondition that would have bound it (its `bootHint`).
- **The same instance is always also container-registered.** `Hash.make(...)` and a constructor-injected `HashManager` hit the same object — the facade is an access style, not a second instance. Framework modules publish the slot first, then call `registerFramework*` (see [Framework modules](./framework-modules.md)).
- **Every slot's reset is registered in the boot-isolation sweep** (`src/modules/Testing/Internal/System/FrameworkGlobalsReset.ts`) so full-boot tests return the process to a clean slate.

Whether a new global may exist at all is a deliberate decision, never a default. The litmus test: *if the global were deleted, could the consumer still get the dependency?* If its creator is wired and could hand the service over, thread it through the construction path instead — only a consumer with genuinely no constructor or caller to receive the dependency justifies a slot. When one is justified, it follows the shared anatomy: a `Global<X>Accessor.ts` wrapper over a module-private slot, usually paired with a camelCase helper (`hash()`), and — only when the static-class form earns it — a suffix-less facade (`Hash`).

The escape hatch has a second primitive for per-request state: **`RequestScopedServiceSlot`** (a sibling file in `GlobalSlots/`, also exported from `voltis/container`) binds a *recipe* — a service token plus the container to resolve it through — instead of an instance, and every read resolves through the ambient **request scope**: an `AsyncLocalStorage` frame (`src/modules/Container/RequestScope/RequestScope.ts`) each kernel opens around one request or command invocation, carrying that invocation's per-request instance store and channel context. `bind` verifies via `ServiceContainer.findRegisteredLifetime` that its token really is registered request-scoped — the resolver only memoises request-scoped registrations in the per-request store, so any other lifetime would silently construct per call — and reads outside a frame, or after the request has settled, fail loud with their own typed errors (a streamed response settles when its stream ends, so producers keep a live scope — `StreamedResponseBody` re-enters the arm-time frame and the kernel defers store disposal to the stream's settlement). Both slot kinds share one serve-time write seal, and their storage — slot boxes and the ALS instance alike — lives on `globalThis` under `Symbol.for(...)` keys for the same cross-bundle reason. See [Request lifecycle](./request-lifecycle.md) for where the frame opens and ends, and [Facades & helpers](../core-concepts/facades-and-helpers.md#request-scoped-facades) for the userland surface.

---

## Why this design

Each property of the Voltis container is a deliberate response to a known footgun in decorator-based DI:

- **No decorators on every class** — userland code stays clean. A `CalendarEventRepository` looks like a normal class, not a metadata-encrusted one. New contributors don't need to know about decorators or `reflect-metadata` to add a class.
- **No `reflect-metadata` runtime dependency** — one less polyfill in the bundle, no global pollution of the `Reflect` namespace, no "did you forget to import `reflect-metadata` first?" gotcha.
- **Boot-time graph validation** — `StructuralGraphValidator` walks the constructor dependencies of every class bound with a class binding (`bind`, `transient`, `singleton`, `requestScoped`; factory bindings are not walked), and finds every missing binding, every circular dependency, every unresolved primitive parameter, and every singleton whose class dependencies reach a request-scoped registration below them before the server accepts a request. Its walk starts from the bindings, from every event listener and subscriber class a module's `events()` hook registered, and from every job class a module's `schedule()` hook scheduled, each of which must be exported from a scanned file: a class the container first meets when a request or a command resolves it — a controller, a command, a global middleware, an input transform — is not a starting point, so a dependency missing below one of those, and below no binding, surfaces when it is first resolved.
- **Full TypeScript types preserved** — `bind(AbstractBase, ConcreteImpl)` uses real class references on both sides, with no type erasure between the type annotation and the runtime registration. A contract is the binding that needs a string key, because TypeScript erases interfaces: the token is the interface's own name, the same name the constructor parameter's type annotation carries, so a renamed interface needs its binding renamed with it.
- **Production-build correctness** — the AST scan happens in dev; in prod the map is pre-compiled into a static registry. The bundled binary contains no TypeScript compiler.

---

## Consequences for contributors (things to internalise)

These are the assumption-revisions that catch out anyone reaching for another container's patterns:

### 1. `ServiceConstructor<T>` is a token type, not an instantiation contract

The signature is `abstract new (...args: any[]) => T` because:
- It's used as a Map key in three registries — `Map.get` needs reference equality, not instantiability.
- It must accept abstract classes (`Clock`, for one) because `container.bind(AbstractBase, ConcreteImpl)` binds an abstract class to its implementation.
- It must accept classes with typed constructors (`EncryptionManager(config, drivers, keyManager)`) — `unknown[]` in contravariant position rejects every typed-parameter class.

Constructor-argument types come from the AST extractor (`ConstructorParameterExtractor` → `ParameterMetadata`), not from this type. Changing `ServiceConstructor` does **not** change what arguments the container passes when it instantiates a class.

### 2. Minification rules exist because the registries are identity-keyed

Framework instance / factory registries use **constructor reference identity** as the Map key. That works because two `import` statements for the same class produce the same constructor reference at runtime — JavaScript module semantics guarantee it.

But minifiers can mangle `constructor.name`, so any code that read `.name` for lookups would be broken in production. That's why:
- `container.registerFrameworkSingleton(Constructor, instance, **typeName**)` requires an explicit `typeName` string.
- Classes that need runtime discovery must be statically exported (`export class Foo`) so the AST scanner can see them.
- `displayName` static properties exist on minification-sensitive classes (exception handlers and exception classes among them), read through `readConstructorName()` by the diagnostics that name a userland class — the exception pipeline, controllers, middleware, resources and the ORM among them. A few container messages (a duplicate binding, an ambiguous class name) read `.name` directly, so a `--minify` build names the minified class there.

See [production builds](../deployment/production-builds.md) for the full set of rules.

### 3. The AST extractor is the source of truth for parameter types

If you want to change how a constructor parameter is resolved, the change goes in `MapCompilation/ConstructorParameterExtractor.ts` or `TypeReferenceNormaliser.ts` — **not** in `ServiceConstructor` or `ServiceToken`. Those type-system contracts only govern call-site type-checking; they have zero effect on runtime resolution.

### 4. A broken binding below a class binding fails the boot, not a request

If you add a new framework service and the boot crashes with `StructuralGraphValidator` complaining about a missing binding, the fix is upstream of the resolver — usually a missing `register*Factory` call in a `FrameworkModule.register()` body. Resist the urge to "make it lazy" by deferring resolution; the boot-time guarantee is load-bearing.

### 5. Three registration verbs, four resolution paths — keep them straight

When debugging a "where does this service come from?" question, mentally walk the resolution order: framework instance → framework factory → userland binding → dependency map. Whichever path owns the service is the file you need to read to understand it.

### 6. A singleton never takes a request-scoped service — checked at boot and at resolution

Two halves enforce one rule (the userland view is in [Singletons and Request-Scoped Services](../core-concepts/service-container.md#singletons-and-request-scoped-services)):

- **`StructuralGraphValidator`** walks each singleton class binding through its constructor parameters, following transients, in the order the resolver dispatches them, and throws `CaptiveDependencyError` on a request-scoped registration. The walk keeps visit state of its own: the structural walk marks a class visited the first time any binding reaches it, so reusing its state would skip a transient first reached from a non-singleton root.
- **`ResolutionPath`** covers factories, which the validator treats as opaque. Every position records the lifetime of the registration it constructs, and `descendInto` throws `CaptiveResolutionError` for a request-scoped key below any singleton position — settled or not, because a lazy resolver a singleton's factory handed out still resolves against the request store of the resolution that built it.

The resolver passes each registration's real lifetime to `descendInto` before any cache or in-flight lookup, so a hit in the request's store or a wait on another caller's construction is refused like a fresh build. Keep that ordering when changing either side. A resolve that starts a fresh path — `context.container.resolve(...)`, a request-scoped facade read — is invisible to the check, the same blind spot cycle detection has.

### 7. The HTTP `Context` has no service resolver

The `Context` a handler receives carries the request, the response and per-request state. It has no method that resolves a service, and it does not expose the container. A resolver there would be service location on the object every handler holds: a dependency fetched that way is declared nowhere, so it is missing from the constructor signatures the container, its graph validation and a reader all go by.

Each consumer reaches its services, request-scoped ones included, through a path of its own:

| Consumer | How it reaches a service |
| --- | --- |
| Controller | Constructor injection, and method parameters on an action. The controller is built per request against the request's store. |
| Middleware | Constructor injection. `MiddlewareResolver` builds the class per dispatch against the request's store, on the global and route stacks alike. |
| Exception handler | Constructor injection, against the same store. |
| Route closure | A facade or helper, and a request-scoped facade for a request-scoped service. A closure has no constructor to inject into. |

These hold together because of one property of the resolver: `ServiceContainer.resolve(token, store)` takes the request's store as an argument and never takes one from the ambient request scope. The kernel passes the store to everything it builds for a request, and a request-scoped facade reads the scope's store and passes it on.

A resolve with no store is judged by where it runs (`DependencyResolver.refuseRequestScopedBuildWithoutStore`):

- **Inside a live request scope it is refused** for a request-scoped registration, the token itself or a dependency below it, with `RequestScopedResolutionWithoutStoreError`. The instance would be a second one that only the caller holds, while the rest of the request shares the one in the scope's store. The usual cause is a route closure calling `app().container.resolve(...)`.
- **Outside any live scope it builds the registration for that call** and keeps it nowhere, so two such calls give two instances. There is no request whose instance it could differ from: boot code, a script, and work left running after its scope ended.

The resolver reads the scope only to refuse. It never uses the scope's store in place of a missing one, and that must stay so when changing `DependencyResolver`: a resolve that starts a fresh path below a singleton's factory, while a request runs, would then put that request's instance into the singleton, where the capture checks cannot see it. A capture by a singleton on the same path is refused first, by `ResolutionPath`, with `CaptiveResolutionError`.

One holder outside the container relies on the refusal: `InputTransformResolver` builds an input transform once, with no store, and keeps it for the life of the application. The kernel calls it inside the request's scope, so a transform whose constructor reaches a request-scoped service is refused, and the resolver rethrows the refusal as `RequestScopedTransformDependencyError`, which names the transform.

A route closure that needs more than a facade gives it becomes a controller action. That is the intended path, and the reason no resolver is added to `Context` for closures.

The `context.resolve(...)` a factory binding calls is the `FactoryResolutionContext`, not the HTTP `Context`: it resolves against the store of the resolution that ran the factory ([Service Container](../core-concepts/service-container.md#the-factoryresolutioncontext)).

---

## Consequences for userland (things app developers should know)

- **Constructor type annotations are load-bearing.** `constructor(private readonly events: EventRepository)` is the binding declaration. Renaming `EventRepository` in the parameter type, or removing it, changes what the container resolves — there is no separate registration list to keep in sync.
- **Interface-only `.ts` files behave specially.** A file containing only `export interface FooInterface { … }` produces no AST class node; the scanner can't see it as a registerable thing. Bind it via `container.bind('FooInterface', ConcreteFoo)` (string token), in the module's service provider, and consume it by typing a constructor parameter as `FooInterface`: the resolver finds the binding by that declared type name. See [Service Container](../core-concepts/service-container.md).
- **Primitive parameters need factories.** A constructor parameter typed as `number` or `string` cannot be auto-resolved (it has no class identity). Use `container.bindFactory(...)` so userland controls how the primitive is sourced.
- **`bind(AbstractClass, ConcreteSubclass)` works because both are real exported class references.** Both halves of the binding survive `import` round-trips at the constructor-identity level. A contract is bound by its interface's name instead, because an interface has no runtime reference — that string token is the sanctioned way to bind one. Any other string alias is an escape hatch, not the default.
- **Type annotations are also what minification-safety rules protect.** When CLAUDE.md says "never rely on `Function.prototype.name`", it's protecting the very identity contract this whole system depends on.

---

## Before you change anything in `src/modules/Container/`

A short reading list:

1. **`Types/ServiceConstructor.ts`** + **`Types/ServiceToken.ts`** — the token contracts. Their docblocks explain why they're shaped the way they are; deviating without reading them is how the variance bug fixed in this very codebase was introduced in the first place.
2. **`DependencyResolver.ts`**, specifically `resolveConstructorToken` (the four-path dispatch) and `performInstantiation` (the **only** `new` call site, with the concrete-narrowing cast).
3. **`MapCompilation/ConstructorParameterExtractor.ts`** — if your change involves how parameter types are determined.
4. **`FrameworkInstanceRegistry.ts`** + **`FrameworkFactoryRegistrationBook.ts`** + **`BindingRegistry.ts`** — the three lookup registries and their identity semantics.
5. **[production builds doc](../deployment/production-builds.md)** — the minification-safety rules that this whole identity-keyed model relies on.

If a change touches DI registration, module discovery, exception dispatch, controllers, routing, or anything reflection-adjacent, also run `bun voltis build --minify` against the example-app — the canonical smoke test for this entire class of footgun.

---

## Related

- [Service Container (how to USE it)](../core-concepts/service-container.md) — the task-oriented reference for app developers.
- [Service Providers](../core-concepts/service-providers.md) — composition-root wiring for userland modules.
- [Module structure](./module-structure.md) — where a module's contracts live, and the service provider that binds them.
- [Modules](../core-concepts/modules.md) — the lifecycle hooks (`register()` / `boot()`) where DI registration lives.
- [Production builds](../deployment/production-builds.md) — minification safety rules, the compiled class registry, and the dev-vs-prod resolver split.
- [Framework modules](./framework-modules.md) — how framework-owned services register into the four resolution paths.
- [Application boot](../system/application-boot.md) — where the dependency graph is built and validated during boot.
- [Request lifecycle](./request-lifecycle.md) — the per-request scope and where resolution happens on each request.

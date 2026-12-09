# Voltis DI / Container — System-Specific Rules

The Voltis Service Container is materially different from every mainstream JavaScript DI container (InversifyJS, tsyringe, typedi, NestJS). It does **not** use decorators, **not** use `reflect-metadata`, and **not** use runtime proxies. It scans your TypeScript source with the TypeScript Compiler API at boot time, extracts constructor parameter types from the AST, and builds a `Map<classKey, ClassMetadata>` that the resolver consults to recursively inject dependencies. Patterns from decorator-based containers do not transfer cleanly. The whole system is identity-keyed (constructor reference equality + AST-extracted parameter types), which is why the minification-safety rules in `CLAUDE.md` exist.

## Mandatory reading

Before changing **anything** in any of these areas, read [`packages/voltis-framework/docs/architecture/dependency-injection.md`](../../packages/voltis-framework/docs/architecture/dependency-injection.md):

- Any file under `packages/voltis-framework/src/modules/Container/`.
- Anything that calls `container.bind*`, `container.singleton*`, `container.requestScoped*`, `container.bindFactory*`, `container.registerFramework*`, or `container.resolve(...)`.
- The body of any `FrameworkModule.register()` or `FrameworkModule.boot()`.
- Any userland `<Name>Module.register()` or `<Name>Module.boot()` hook.
- `Types/ServiceConstructor.ts`, `Types/ServiceToken.ts`, `Types/ClassMetadata.ts`, `Types/ParameterMetadata.ts`, `Types/Binding.ts`, `Types/CompiledClassRegistry.ts`.
- Anything in `MapCompilation/` (the AST scanner).
- `DependencyResolver.ts`, `FrameworkInstanceRegistry.ts`, `FrameworkFactoryRegistrationBook.ts`, `BindingRegistry.ts`, `StructuralGraphValidator.ts`.

The page is short and pays for itself before the first wrong assumption.

## Hard rules

These flow from the architecture page; they are the rules most likely to be violated by reflexively applying patterns from other containers.

- **Constructor-argument types come from the AST extractor, not from `ServiceConstructor<T>`.** `ServiceConstructor<T>` is a token-identity type used as Map keys and call-site type-checking. Changing it does not change what the container passes when it instantiates a class — that data lives in `ClassMetadata.constructorParameters`, extracted from the TypeScript AST by `MapCompilation/ConstructorParameterExtractor.ts`.

- **There are four resolution paths, in this exact order:** `FrameworkInstanceRegistry` → `FrameworkFactoryRegistrationBook` → `BindingRegistry` → AST-driven dependency-map fallback. When debugging "where does this service come from?", walk the order. Each path has a different file as its source of truth.

- **The container itself calls `new` in exactly one place** — `DependencyResolver.performInstantiation`. Framework singletons are Map-lookup-only; framework factories run user code; userland bindings dispatch to the dependency-map path. If your change wants to add a second `new` site, stop and reconsider — you are almost certainly modelling something wrong.

- **The registries are identity-keyed.** Constructor references in a `Map<ServiceConstructor, …>` rely on JavaScript module-singleton semantics — two imports of the same class produce the same reference. This is why every minification-safety rule in `CLAUDE.md` matters: anything that reads `.name`, anything that depends on file paths at runtime, anything that registers a framework service without an explicit `typeName` string literal breaks this contract.

- **Errors below a `register()`-time class binding surface at boot, never at first request.** `StructuralGraphValidator` runs once, after every module's `register()` (its service providers' `register()` included), `events()` hook and `schedule()` hook, and before any userland module's `boot()`, and walks the dependency graph from every class binding made by then, and from every listener and subscriber class the `events()` hooks registered (each must be exported from a scanned file, or the boot fails with `UnplaceableRootClassError`) and every job class the `schedule()` hooks scheduled (the queue has already checked each can be found again; one of the framework's own jobs is built by its factory, so it is not walked), rejecting missing bindings, circular dependencies, and unresolvable primitive parameters below one before the server accepts traffic. If your change makes a binding "lazy" to escape a boot-time error, you are removing the load-bearing guarantee. Fix the binding instead. Nothing refuses a class binding made later, and nothing walks it: one a userland module or service provider makes in its `boot()`, or after, fails at its first resolution when a wiring error sits below it. A class only a request or a command resolves — such as a routed controller, a route's or group's middleware, a global middleware, an exception handler, a command, an input transform — is not a root either, so a wiring error (a missing binding, a cycle, a required primitive) that only it reaches fails at its first resolution, not at boot. TODO (post-MVP): seed those classes as validation roots.

- **A global accessor (`setGlobalX`/`getGlobalX`, and the `config()` / `log()` / `Hash.*` facades built on them) is the escape hatch for consumers with *no DI wiring path* — not a default way to reach a service.** Before putting a service on a `globalThis` slot, ask: *what reads it, and is that reader wired?* A global is justified ONLY when the consumer genuinely cannot be injected or threaded — free functions, static facades, and value objects that nothing wired ever constructs with the dependency to hand. That is precisely why `config()` / `log()` / `Hash.*` are globals: they have no constructor and no caller that could pass the value in. It is the WRONG tool when the consumer is wired, or is *constructed by* something that is — e.g. a per-request value object (`HttpRequest`) built by a long-lived, container-aware object (`HttpServer`). There, resolve the service from the container once and **thread it through the construction path**; a value object reaching into `globalThis` to fetch a service is service-location-via-global and hides a dependency the four resolution paths exist to make explicit. Litmus test: *"if I deleted the global, could the consumer still get the dependency?"* — if its creator is wired and could hand it over, thread it; only if there is genuinely no constructor or caller to pass it is a global appropriate. Tell-tale smell: needing a `reset…()` accessor purely for test isolation usually means you reached for a global where threading belonged. Once a global HAS passed this test, its anatomy — the three layers, naming, and the slot contract — is defined in [`voltis-facades-and-helpers.md`](./voltis-facades-and-helpers.md), for BOTH slot kinds: the singleton `GlobalServiceSlot` (binds an instance) and the request-scoped `RequestScopedServiceSlot` (binds a token/container recipe, resolves per call through the ambient `RequestScope` frame, and verifies at bind time via `container.findRegisteredLifetime(token)` that the token really is registered request-scoped).

- **The HTTP `Context` has no service resolver, and none is to be added.** A `context.resolve()` would put service location on the object every handler holds: a dependency fetched that way is declared nowhere, so it is missing from the constructor signatures the container, its graph validation and a reader all go by. Each consumer already has a path to its services, request-scoped ones included:
  - **A controller, a middleware and an exception handler take them in their constructor.** Each is built per request against that request's own store, so a request-scoped dependency is the request's instance. A controller action can take them as method parameters too.
  - **A route closure has no constructor, so it uses a facade or helper**, and a request-scoped facade (`RequestScopedServiceSlot`) for a request-scoped service. A closure that needs more than that becomes a controller action.
  - **`container.resolve(token)` never reads the ambient request scope.** With no store passed, it builds a request-scoped registration for that call and keeps it nowhere, so it is never the way to reach a request-scoped service from inside a request.

  `context.resolve(...)` inside a factory is the `FactoryResolutionContext`, a different object, and stays as it is.

- **For changes that touch DI registration, module discovery, exception dispatch, controllers, routing, or anything reflection-adjacent: validate by running `bun voltis build --minify` on the example-app.** That flag is the canonical smoke test for this entire class of bug.

## When in doubt

Read the architecture doc. The system is small enough to keep in your head once you've read it once, but the assumptions are specific enough that "applying generic DI patterns from another library" is reliably the wrong move.

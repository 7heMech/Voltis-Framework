# Service Container

The Voltis Service Container is a first-class Dependency Injection (DI) container — the central mechanism through which services are registered, resolved, and wired together throughout your application.

---

## What is Dependency Injection?

**Dependency Injection (DI)** is a design pattern where a class receives its dependencies from an external source rather than constructing them itself. Instead of writing:

```typescript
class OrderService {
    private readonly repository = new OrderRepository(); // tight coupling
}
```

You declare what you need, and the container provides it:

```typescript
class OrderService {
    public constructor(
        private readonly repository: OrderRepositoryInterface // injected
    ) {}
}
```

**Inversion of Control (IoC)** is the broader principle underlying DI: instead of your code controlling its dependencies, you invert control — the framework decides when and how to build and connect objects.

The Voltis Service Container implements both: you describe your bindings and lifetimes, and the container walks the dependency graph, creates all necessary objects, and injects them automatically at runtime — **without decorators, without reflection hacks, and without listing parameters as strings**.

---

## How Voltis Resolves Dependencies

Voltis uses a **boot-time static analysis** approach rather than TypeScript decorators (e.g. `@Injectable`). At startup, the framework:

1. Scans your `modules/` and `shared/` directories with the TypeScript compiler API.
2. Builds an in-memory **dependency map** — a registry of every class, its constructor parameters, and their TypeScript types.
3. Uses that map to walk dependency chains and auto-inject dependencies at runtime.

This means:

- No decorator boilerplate on every class.
- Full TypeScript type information is used.
- Cycles and missing dependencies below every class binding are detected **at boot**, before any request is served ([Boot-time dependency graph validation](#boot-time-dependency-graph-validation)).

The dependency map is cached on disk and only rebuilt when source files change, keeping startup fast even in large applications.

> **Going deeper.** This page covers *how to USE the container*. For *how the system actually works under the hood* — the four resolution paths, the AST scan internals, the constructor-identity model, and the assumptions to revise if you're coming from InversifyJS / tsyringe / NestJS — see [Dependency Injection (architecture)](../architecture/dependency-injection.md). Required reading before touching anything in `src/modules/Container/`.

---

## Accessing the Container

The container is available inside a module's `register()` and `boot()` methods. You do not create a container manually — Voltis manages it for you.

```typescript
import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";

export class BillingModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // register your bindings here
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        // use already-registered services here
    }
}
```

See [Modules](./modules.md) for full lifecycle documentation. A module binds the contracts its Application layer depends on in a [Service Provider](./service-providers.md), which its `register()` registers.

---

## Registering Bindings

### Binding an Interface to a Concrete Class

When a class depends on an **interface** (which TypeScript erases at runtime), you must explicitly bind the interface name to a concrete implementation. Voltis uses the **interface name as a string token**. A module binds the contracts its Application layer depends on in its [service provider](./service-providers.md):

```typescript
// modules/Orders/Infrastructure/Providers/OrdersServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { OrderRepository } from '@modules/Orders/Infrastructure/Persistence/OrderRepository';
import { OrderSummaryReadModel } from '@modules/Orders/Infrastructure/Persistence/OrderSummaryReadModel';

export class OrdersServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('OrderRepositoryInterface', OrderRepository);
        container.bind('OrderSummaryReadModelInterface', OrderSummaryReadModel);
    }
}
```

When any class has a constructor parameter typed as `OrderRepositoryInterface`, Voltis will resolve and inject the bound `OrderRepository` automatically. Where contracts live and why they are bound in the provider is set out on [Module structure](../architecture/module-structure.md).

### Concrete Class Bindings

Concrete classes with no ambiguity can be bound directly using the class constructor as the token:

```typescript
container.bind(ShippingRateCalculator, ShippingRateCalculator);
```

Both string and constructor tokens are valid. For interfaces (which are erased at runtime), string tokens are required.

---

## Service Lifetimes

Every binding has a **lifetime** that controls how instances are created and reused.

### `container.bind()` — Transient

A new instance is created every time the service is resolved. This is the default.

```typescript
container.bind("OrderRepositoryInterface", OrderRepository);
container.transient("OrderRepositoryInterface", OrderRepository); // identical
```

Use transient for stateless or cheap-to-create services.

### `container.singleton()` — Singleton

One instance is created and then reused for the entire application lifetime.

```typescript
container.singleton("SearchClient", SearchClient);
```

Use singletons for expensive shared resources like database connections, configuration objects, or caches. A singleton may not take a request-scoped service — see [Singletons and Request-Scoped Services](#singletons-and-request-scoped-services).

"Application lifetime" ends at [graceful shutdown](../system/shutdown.md#container-disposal): the container releases every held instance in the sequence's `container-dispose` step, and resolving from — or registering on — it afterwards throws `ContainerDisposedError` — a use-after-shutdown bug fails loud instead of running against torn-down services.

### `container.requestScoped()` — Request-Scoped

One instance per HTTP request. All classes resolved during the same request share the same instance, even when they resolve it concurrently. The request's instances are released when its scope ends. The console channel has the same shape: one command invocation is the console channel's "request", with its own per-invocation instances.

```typescript
container.requestScoped(CalendarVisit, CalendarVisit);
```

Use request-scoped for objects that hold per-request state — the example app's `CalendarVisit`, say, which carries one visit token per request.

The request's [unit of work](../database/orm/unit-of-work.md) — the rows it loaded and the writes it staged — is per-request state the framework keeps itself. It is not a container service: every request scope has its own, application code reaches it through the commit methods on its base classes ([The application layer](./application-layer.md)), and no app registers one.

Beyond constructor injection, request-scoped services are also reachable **ambiently**: the kernel opens a request scope (an `AsyncLocalStorage` frame carrying the request's per-request store) around every dispatch, which is what lets a [request-scoped facade](./facades-and-helpers.md#request-scoped-facades) resolve the current request's instance from a static call site — a plain route closure included — without any store being threaded to it. Explicit threading (`container.resolve(token, store)`) and the ambient scope hit the same store — controllers, middleware on both stacks, the exception layers, streaming producers, and facade reads all observe one instance per request. The one path outside that contract is a **bare** `container.resolve(token)` with no store (e.g. via `app().container`). The container never takes a store from the scope by itself, so inside a request, a command or a job a bare resolve that reaches a request-scoped service, as the token or as a dependency below it, is refused with `RequestScopedResolutionWithoutStoreError`: the instance it built would be a second one, apart from the one the rest of the request shares. Reach request-scoped services through injection or a facade, never a bare resolve. Outside any scope, as in a module's `boot()`, a bare resolve builds a request-scoped service for that one call and keeps it nowhere.

### Singletons and Request-Scoped Services

A singleton is built once and kept for the life of the application. If it took a request-scoped service while being built — in its constructor, directly or through a transient it takes — it would keep that instance and share it with every request after the one that built it: one request's visit or session handed to the next. A singleton first built outside a request, in a module's `boot()` say, would keep a private instance no request owns.

The container refuses this at two moments:

- **At boot.** Graph validation walks every singleton class binding through its constructor parameters, following transients — a transient a singleton takes lives as long as the singleton does — and fails the boot with `CaptiveDependencyError` when a path reaches a request-scoped registration. The error names the whole path, each step with its lifetime, and the fix.
- **At resolution**, for what validation cannot see into: factories. Resolving a request-scoped service anywhere below a singleton on one resolution path throws `CaptiveResolutionError` — while the singleton is being built, and afterwards through a resolver its factory handed out. The refusal covers every way the service could have been served: built fresh, taken from the request's store, or waited on while another caller builds it.

```typescript
// Illustrative — CalendarVisit is registered request-scoped:
//   container.requestScoped(CalendarVisit, CalendarVisit);

// ❌ Refused at boot: the singleton's constructor takes the request-scoped service.
//    class VisitAuditor { constructor(private readonly visit: CalendarVisit) {} }
container.singleton(VisitAuditor, VisitAuditor);

// ❌ Refused at resolution: a singleton factory resolves it while the singleton is being built…
container.bindFactorySingleton(VisitReport, async (context) => {
    return new VisitReport(await context.resolve(CalendarVisit));
});

// ❌ …or later, through a lazy resolver the factory hands out.
container.bindFactorySingleton(VisitReport, (context) => {
    return new VisitReport(() => context.resolve(CalendarVisit));
});
```

```text
CaptiveDependencyError: Singleton 'VisitAuditor' depends on request-scoped 'CalendarVisit':
VisitAuditor (singleton) -> CalendarVisit (request-scoped). A singleton is built once and kept for
the life of the application, and a transient it holds is kept as long, so the 'CalendarVisit' it
receives while being built would be shared with every later request. Register 'VisitAuditor' as
request-scoped or transient, or take 'CalendarVisit' per call instead of in a constructor: as a
method argument, or through a request-scoped facade read inside the method.
```

The lazy resolver is refused because `context.resolve(...)` resolves against the request store of the resolution that ran the factory. For a singleton that is the resolution that first built it, so a lazy resolver called later would hand that request's instance to whichever request is calling, fail once that request has ended, or — for a singleton built outside a request — build an instance on every call that no request shares. A lazy resolver can still reach singletons and transients; only request-scoped services are refused through it.

#### What Stays Legal

A singleton may still work with request-scoped data. It takes it per call, never while it is being built:

- **As a method argument.** The caller — a controller, a middleware, or a request-scoped or transient service — already holds the request's instance and passes it in.
- **Through a [request-scoped facade](./facades-and-helpers.md#request-scoped-facades) read inside the method.** Each call resolves the instance of the request it runs in.

```typescript
import type { CalendarVisit } from '@modules/Calendar/Application/Services/CalendarVisit';
import { Visit } from '@modules/Calendar/Interface/Facades/Visit';

export class VisitAuditor
{
    // ✅ As a method argument: the caller passes its request's instance.
    public describe(visit: CalendarVisit, page: string): string
    {
        return `${page} viewed during visit ${visit.token()}`;
    }

    // ✅ Through a request-scoped facade read inside the method.
    public async currentToken(): Promise<string>
    {
        return (await Visit.current()).token();
    }
}
```

The other fix is the holder's lifetime: register it request-scoped (one instance per request) or transient (one per resolution), and it may take request-scoped services in its constructor.

#### What the Checks Cannot See

Both checks follow the dependencies the container resolves for a construction. A capture made through something that starts a fresh resolution is not refused: `context.container.resolve(...)` inside a factory, and a request-scoped facade read while a singleton is being built — inside its factory or its constructor. The same escapes hide a cycle from cycle detection; see [What Cycle Detection Cannot See](#what-cycle-detection-cannot-see). Take a factory's dependencies with `context.resolve(...)`, and read request-scoped facades in methods, never during construction. One of these escapes is closed while a request runs: a `context.container.resolve(...)` that passes no store is refused there for a request-scoped service, with `RequestScopedResolutionWithoutStoreError`. One that passes a store, or that runs outside any scope, as at boot, is not.

Nor can the checks see a long-lived holder the container does not know about. They apply to singleton *registrations*; a service the container builds as transient and something else then keeps for good is outside them — an [input transform](./http/input-transforms.md), which the kernel resolves once and caches, or a singleton facade bound in `boot()` to an instance resolved there. An input transform is covered another way for request-scoped services: the kernel builds it inside a request with no store, where a request-scoped service in its constructor is refused. A transient one is still kept with it.

---

## Factory Bindings

Some classes cannot be constructed automatically by the container — most commonly because their constructors take a mix of DI-injectable dependencies **and** primitive configuration values (strings, numbers, booleans). Voltis provides **factory bindings** for these cases: you supply a function that constructs the instance, and the container still owns lifetime, caching, and injection.

### When to Use a Factory Binding

Use a factory binding when **any** of the following is true:

- The class requires a primitive constructor parameter (API keys, URLs, ports, flags). The container cannot auto-inject primitives.
- The class requires configuration computed from another service at construction time.
- You need async setup during construction (e.g. opening a connection before the instance is usable).
- You want to hand-pick which of several implementations to return based on runtime state.

If a class is reachable from a class binding (e.g. `container.singleton(...)`) and has a **required primitive** constructor parameter with no factory binding, the boot-time graph validator throws a clear error directing you here. The error looks roughly like this:

```text
Class 'StripeBillingClient' (modules/Billing/.../StripeBillingClient.ts#StripeBillingClient)
has a required primitive constructor parameter 'apiKey: string'. The container cannot
auto-inject primitive values (strings, numbers, booleans, etc.). Register a factory
binding for this class that supplies the primitive explicitly, e.g.:
    container.bindFactorySingleton('StripeBillingClientToken', (context) => new StripeBillingClient(/* pass 'apiKey' here */));
Or make the parameter optional if its absence is valid at runtime.
```

If you see this at boot, either register a factory binding for the class (see below) or — if the primitive is genuinely optional — mark the parameter optional (`apiKey?: string`) so the resolver can correctly pass `undefined`.

### The Three Lifetime Variants

Factory bindings mirror the three class-binding lifetimes one-for-one:

```typescript
container.bindFactory("PricingStrategy", (context) => {
    return new PricingStrategy({ marginPercent: 12 });
});

container.bindFactorySingleton("SearchClient", async (context) => {
    const config = await context.resolve(ConfigService);
    return new SearchClient(config.searchUrl);
});

container.bindFactoryRequestScoped("RequestLogger", (context) => {
    return new RequestLogger({ level: "info", requestId: randomUUID() });
});
```

| Method                              | Factory invoked              | Instance cached              |
| ----------------------------------- | ---------------------------- | ---------------------------- |
| `container.bindFactory`             | Once per `resolve()` call    | Not cached (transient)       |
| `container.bindFactorySingleton`    | At most once, ever           | For the container's lifetime |
| `container.bindFactoryRequestScoped`| Once per request-scoped store | For the duration of one request |

Every factory binding method also calls the same token-collision guard that the class bindings use — registering a factory binding on a string token that collides with a framework-registered instance (e.g. `Router`) throws immediately at the bind call site.

### Token Types

Like class bindings (`container.bind`, `container.transient`, `container.singleton`, `container.requestScoped`), every factory binding method accepts either a **string token** or a **class constructor** as its first argument:

```typescript
// String token — for interfaces, which TypeScript erases at runtime.
// The URL is declared in env.schema.ts and surfaced through
// config/services.ts — factories read config(), never process.env.
container.bindFactorySingleton("SearchClientInterface", async (context) => {
    return new MeiliSearchClient(config.getOrFail<string>("services.search.url"));
});

// Constructor token — preferred for concrete classes (type-safe, refactor-safe)
container.bindFactorySingleton(MeiliSearchClient, async (context) => {
    return new MeiliSearchClient(config.getOrFail<string>("services.search.url"));
});
```

Use strings for interfaces, constructors for concrete classes — the same rule as class bindings.

### The `FactoryResolutionContext`

Every factory receives a single `context` argument with three members:

```typescript
// Illustrative — inside a module's register(container); TemplateService and InvoiceRenderer are your own classes
import type { FactoryResolutionContext } from "voltis/container";

container.bindFactorySingleton("InvoiceRenderer", async (context: FactoryResolutionContext) => {
    // Preferred: scoped resolve helper that auto-threads the active request-scoped store
    const templates = await context.resolve(TemplateService);

    // Escape hatch: the full ServiceContainer, for APIs not exposed through context
    if (!context.container.has("PdfEngine")) {
        throw new Error("PdfEngine must be registered before InvoiceRenderer is resolved.");
    }

    // Raw handle to the active request store, for advanced threading
    void context.requestScopedInstanceStore;

    return new InvoiceRenderer(templates);
});
```

- **`context.resolve(token)`** — The preferred API for resolving other services inside a factory. It automatically threads the active request-scoped store so request-scoped dependencies are shared correctly within one request. Accepts an optional type parameter (`context.resolve<HttpClientInterface>("HttpClientInterface")`) so string-token resolves stay type-safe without a manual cast. A singleton's factory is refused request-scoped services through it, while the singleton is being built and through any lazy resolver the factory hands out — see [Singletons and Request-Scoped Services](#singletons-and-request-scoped-services).
- **`context.container`** — The underlying `ServiceContainer` for the rare cases you need something beyond `resolve` (e.g. `context.container.has(...)`). Do not resolve a factory's dependencies through it: `context.container.resolve(...)` starts a fresh resolution outside cycle detection — see [What Cycle Detection Cannot See](#what-cycle-detection-cannot-see).
- **`context.requestScopedInstanceStore`** — Whether this is defined depends on the top-level `container.resolve(...)` call that triggered this factory, not on the factory's own lifetime. If the caller passed a store (e.g. during HTTP request handling), it's forwarded here regardless of whether the factory is transient, singleton, or request-scoped. If the caller didn't pass one (e.g. during module `boot()` or any plain `container.resolve(token)`), this is `undefined`. Most factories should just use `context.resolve(...)`, which handles the threading automatically.

### Sync and Async Factories

Factories may return their instance **synchronously or asynchronously** — the container awaits the result uniformly:

```typescript
// Sync
container.bindFactory("SyncWidget", () => new Widget({ colour: "red" }));

// Async
container.bindFactorySingleton("SearchClient", async (context) => {
    const config = await context.resolve(ConfigService);
    const client = await SearchClient.connect(config.searchUrl);
    return client;
});
```

### Rules for Factories

Factories are a narrow escape hatch for construction. The container enforces these rules at runtime:

1. **Factories must not register new bindings.** Calling `container.bind(...)`, `container.bindFactory(...)`, or any of their siblings from inside a factory throws immediately. Factories are for construction, not configuration — register all bindings in a module's `register()` method.

2. **Concurrent resolutions are coalesced.** If two callers resolve a singleton-factory binding at the same moment, the container invokes the factory exactly once and both receive the same instance. Request-scoped factories coalesce the same way within one request: concurrent resolutions against the same request's store share one invocation, while separate requests — and resolutions with no store — never share. You do not need to add your own locking inside the factory.

3. **Cycles are detected.** If factory A resolves factory B which resolves factory A (directly or transitively), the container throws a `Circular dependency detected` error with the full cycle path. Cycle detection is shared with normal class-based DI, so any mixed cycle (class → factory → class) is caught too — as is a cycle whose two ends are first resolved at the same moment, which would otherwise leave each construction waiting on the other's: both callers receive the error instead. Each `context.resolve(...)` call is tracked on a branch of its own, so a factory may resolve several dependencies at once — `await Promise.all([context.resolve(A), context.resolve(B)])` — without the branches mistaking each other, or a dependency they share, for a cycle. Detection follows the `context.resolve(...)` calls a factory awaits; [What Cycle Detection Cannot See](#what-cycle-detection-cannot-see) covers what falls outside it.

4. **A singleton's factory cannot take request-scoped services.** A request-scoped `context.resolve(...)` anywhere below a singleton's construction — in the singleton's own factory, or a transient factory it takes — throws `CaptiveResolutionError`, as does one made later through a lazy resolver the factory handed out. See [Singletons and Request-Scoped Services](#singletons-and-request-scoped-services).

### What Cycle Detection Cannot See

Cycle detection follows a factory's dependencies through the `context.resolve(...)` calls it awaits. These patterns step outside that, and the container cannot protect you from them:

- **Resolving through anything other than `context.resolve(...)`.** `context.container.resolve(...)` and a [request-scoped facade](./facades-and-helpers.md#request-scoped-facades) read (`await Visit.current()`) each start a fresh resolution that knows nothing of the factory that issued it. A dependency cycle passing through one is never reported as `Circular dependency detected`. It surfaces as `RangeError: Maximum call stack size exceeded`, or — when the factories await anything before reaching for each other — as a resolution that never settles: for a request-scoped service, a request that hangs. Take a factory's dependencies with `context.resolve(...)`, and keep `context.container` for checks such as `has(...)`. A singleton capturing a request-scoped service through either escape is not refused either — see [What the Checks Cannot See](#what-the-checks-cannot-see).
- **Leaving a `context.resolve(...)` un-awaited.** Await every `context.resolve(...)` before the factory returns; awaiting several together with `Promise.all` is fine. A resolve left running in the background has no dependable outcome, because what it is checked against depends on timing. While the service that started it is still being built, asking for that service is refused as a circular dependency — a rejection nothing awaits. Once that service is built, asking for it is no longer checked at all. And a background resolve can make a different resolution running at the same moment fail with `Circular dependency detected` for a cycle that does not exist. Start background work — a cache warm-up, say — from code that already holds the built service, such as a module's `boot()` hook for a singleton, never from inside its factory.

```typescript
// Illustrative — how a factory should reach another service, and how it should not.
container.bindFactorySingleton("ReportBuilder", async (context) => {
    // ✅ Awaited through context.resolve — a cycle is detected.
    const [templates, exchangeRates] = await Promise.all([
        context.resolve(TemplateService),
        context.resolve(ExchangeRateFeed),
    ]);

    // ❌ A fresh resolution — a cycle passing through it is never detected.
    const archive = await context.container.resolve(ReportArchive);

    // ❌ Never awaited — outside cycle detection, and its outcome depends on timing.
    void context.resolve(ReportCacheWarmer);

    return new ReportBuilder(templates, exchangeRates, archive);
});
```

These are known limitations of cycle detection. Detecting a cycle that passes through a fresh resolution is *Not yet implemented*.

### When a Factory Throws

If your factory function throws (synchronously or via a rejected promise), the error propagates out of the originating `container.resolve(...)` call — and out of every concurrent resolution coalesced onto that invocation. The container **does not cache failures**:

- **Transient** factories are not cached in any lifetime, so failure is a no-op for the cache.
- **Singleton** factories clear their in-flight entry in a `finally` block before rethrowing. The next `resolve()` call re-runs the factory from scratch.
- **Request-scoped** factories do not populate the request store on failure. Any subsequent resolution within the same request will attempt the factory again.

This means a transient failure (e.g. a one-off network error during async setup) doesn't poison the container — retrying usually just works:

```typescript
container.bindFactorySingleton("SearchClient", async (context) => {
    // If this rejects, the singleton cache is not populated and the next
    // container.resolve("SearchClient") will retry the whole factory.
    return await SearchClient.connect(config.getOrFail<string>("services.search.url"));
});
```

### Combining DI with Primitives (the canonical pattern)

```typescript
export class StripeBillingClient
{
    public constructor(
        private readonly httpClient: HttpClientInterface,  // DI-injectable
        private readonly apiKey: string,                   // primitive — needs factory
        private readonly environment: "live" | "test"      // primitive — needs factory
    ) {}
}

export class BillingModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.bindFactorySingleton(StripeBillingClient, async (context) => {
            const httpClient = await context.resolve<HttpClientInterface>("HttpClientInterface");
            return new StripeBillingClient(httpClient, config.getOrFail<string>("services.stripe.apiKey"), "live");
        });
    }
}
```

When another class declares `StripeBillingClient` as a constructor parameter, auto-injection dispatches through the factory binding — the container never tries to build the class by reflection.

### Factory-Bound Classes and Graph Validation

Classes constructed via a factory are **opaque leaves** in the dependency graph. The boot-time validator does not walk their declared constructor parameters because the factory is responsible for producing a valid instance. This is what lets factory bindings solve the required-primitive case without false-positive validation errors. It is also why a singleton factory that takes a request-scoped service is refused when it resolves one rather than at boot — see [Singletons and Request-Scoped Services](#singletons-and-request-scoped-services).

---

## Third-Party npm Packages

Auto-injection works by scanning your application's `modules/` and `shared/` directories at boot to build the dependency map. **Classes inside `node_modules/` are not scanned**, so a third-party class cannot be auto-resolved by its constructor alone — you must register it explicitly in a module's `register()` method. These patterns cover the common cases:

### 1. Stateless class, no constructor arguments

Bind the npm class directly under its own constructor token. Any of the lifetime methods work the same way they would for your own classes — pick based on how you want instances shared:

```typescript
import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";
import { Logger } from "some-logger-package";

export class LoggingModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.singleton(Logger, Logger);     // shared instance (typical for loggers / SDK clients)
        // container.bind(Logger, Logger);        // transient — new instance every resolve
        // container.requestScoped(Logger, Logger); // one instance per HTTP request
    }
}
```

Any class declaring `Logger` as a constructor parameter will receive whatever the registered lifetime dictates. `singleton()` is the common choice for npm libraries (logger clients, HTTP clients, caches, etc.) because you usually want a single shared instance, but `bind()` / `requestScoped()` are equally valid.

### 2. Needs configuration — use a factory (the common case)

Most third-party SDKs (Stripe, database drivers, HTTP clients, cloud provider SDKs, etc.) need API keys, URLs, or pool sizes at construction time. That's exactly what [factory bindings](#factory-bindings) exist for:

```typescript
import Stripe from "stripe";
import { config } from "voltis/config";
import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";

export class BillingModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // The key is declared in env.schema.ts and surfaced through a
        // config/services.ts file — read via config(), never process.env.
        container.bindFactorySingleton(Stripe, () => {
            return new Stripe(config.getOrFail<string>("services.stripe.apiKey"), { apiVersion: "2023-10-16" });
        });
    }
}
```

### 3. Bind your own interface to a third-party adapter

When you want to keep your domain code independent of a specific npm package, define an interface in your own code and wire a thin adapter behind it. Consumers depend on the interface; the npm package stays an implementation detail you can swap in tests or future refactors. Here the Stripe client from the example above goes behind a payment gateway of the app's own:

```typescript
// Illustrative — shared/SharedModule.ts, with the adapter inlined; it would
// normally live in shared/Infrastructure/Services/.
import type { PaymentGatewayInterface } from "@shared/Application/Contracts/PaymentGatewayInterface";
import Stripe from "stripe";
import { config } from "voltis/config";
import type { ServiceContainer } from "voltis/container";
import { Module } from "voltis/system";

class StripePaymentGateway implements PaymentGatewayInterface
{
    public constructor(private readonly stripe: Stripe) {}

    public async createPayment(amountInMinorUnits: number, currency: string): Promise<string>
    {
        const paymentIntent = await this.stripe.paymentIntents.create({ amount: amountInMinorUnits, currency: currency });

        return paymentIntent.id;
    }
}

export class SharedModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.bindFactorySingleton("PaymentGatewayInterface", () => {
            return new StripePaymentGateway(new Stripe(config.getOrFail<string>("services.stripe.apiKey")));
        });
    }
}
```

Any class declaring `PaymentGatewayInterface` as a constructor parameter receives the adapter automatically, without ever importing `stripe` itself. A thin app-wide contract like this one, which only wraps a client, lives in `shared/Application/Contracts/` and is bound in `SharedModule`'s `register()`; a module's own contracts are bound in its [service provider](./service-providers.md).

### 4. Use it directly — no DI at all

Not every npm package needs to be in the container. If you don't need a shared instance, construction-time configuration, or test substitution via the container, it's perfectly fine to import the package and use it inline like any other library:

```typescript
import { MarkdownRenderer } from "some-markdown-package";

export class DocumentationService
{
    public renderPreview(source: string): string
    {
        const renderer = new MarkdownRenderer({ breaks: true });
        return renderer.render(source);
    }
}
```

The container is opt-in — not every dependency has to flow through it. Reach for a binding when you genuinely benefit from lifetime management (shared singletons, request-scoped state, swappable implementations in tests). For stateless utilities, one-off helpers, or pure value constructors, direct `new ...()` is the simpler choice and there's no cost to the rest of the system.

---

## Resolving Services

### Automatic Resolution (Recommended)

You rarely resolve services directly. Simply declare what your class needs in its constructor, and Voltis injects it automatically:

```typescript
export class InvoiceService
{
    public constructor(
        private readonly repository: InvoiceRepositoryInterface,
        private readonly payments: PaymentGatewayInterface
    ) {}
}
```

As long as `InvoiceRepositoryInterface` and `PaymentGatewayInterface` are bound — a module's contracts in its service provider, an app-wide one in `SharedModule` — Voltis resolves the full chain automatically.

### Manual Resolution

You can also resolve directly from the container when you need runtime access, for example inside a module's `boot()` hook:

```typescript
public override async boot(container: ServiceContainer): Promise<void>
{
    const router = await container.resolve(Router);
    router.get("/invoices", InvoiceController.index);
}
```

`container.resolve()` is async because the first resolution of a class may need to dynamically import its module.

---

## Checking Whether a Service is Bound

```typescript
container.has("OrderRepositoryInterface");     // string token check
container.has(ShippingRateCalculator);         // constructor token check
```

Returns `true` if the service has been registered, either as an explicit binding or as a framework-registered instance. Factory bindings are treated identically to class bindings for this check — `has()` does not distinguish between them.

### Inspecting a registration's lifetime

`findRegisteredLifetime()` reports *how* a token is registered — the declared `Lifetime` of its registration, or `null` when the container holds no registration for it:

```typescript
// Illustrative — inside a module's register(container), with CalendarVisit registered request-scoped
container.findRegisteredLifetime(CalendarVisit);  // "request-scoped"
container.findRegisteredLifetime(ShippingRateCalculator);   // "singleton" | "transient" | "request-scoped"
container.findRegisteredLifetime("NotBound");     // null
```

This is registration introspection, not resolution — nothing is constructed. The walk mirrors `has()`'s precedence (framework instances are singleton by definition, then framework factories, then userland bindings). Two edges worth knowing: `null` means "no explicit registration", not "unresolvable" — an unregistered concrete class still resolves through the dependency-map fallback, transiently, but has no *declared* lifetime to report; and the answer covers direct `resolve(token)` calls, while constructor auto-injection can honour a different binding on the concrete class. The canonical consumer is the request-scoped facade slot, whose `bind` fails loud at boot unless its token reports `Lifetime.REQUEST_SCOPED`.

---

## Boot-Time Dependency Graph Validation

Voltis validates the dependency graph below every class binding, and below every event listener and subscriber a module registers, at boot, before accepting any requests. A wiring problem there surfaces at startup, not on the first affected HTTP request; one below a class only a request or a command resolves, and no binding reaches, surfaces at that class's first resolution, as the end of this section describes.

The validator walks every class reachable from a class binding (`container.bind`, `container.transient`, `container.singleton`, `container.requestScoped`), from a listener or subscriber class a module's `events()` hook registered, or from a job class a module's `schedule()` hook scheduled, and catches:

- **Missing bindings** — an interface-typed parameter with no concrete binding, or a class-typed parameter whose class cannot be found in the dependency map.
- **Circular dependencies** — `A -> B -> A`, reported with the full chain path in the error message, each class named by its key: its file and its name (`modules/Billing/Application/Services/InvoiceService.ts#InvoiceService`).
- **Required primitive constructor parameters with no factory binding** — `string`, `number`, `boolean`, etc. cannot be auto-injected; see [Factory Bindings](#factory-bindings) for the remedy.
- **Required constructor parameters with no declared type annotation** — typically destructured parameters like `constructor({ alpha }: { alpha: string })`. The container cannot auto-inject values whose type cannot be identified; make the parameter optional, give it a typed form, or refactor into individually-typed constructor parameters.
- **Ambiguous class names** (outside a compiled build, which finds classes by identity) — a class binding's implementation, or the class a factory binding is registered on (`container.bindFactory(Foo, …)` and its variants), sharing its `.name` with another class in your scanned userland (`modules/` + `shared/`). The validator finds these classes by name, so it cannot tell which one the binding names; rename one. Other same-named classes pass the boot, a class binding's token among them, since a token is matched by identity; resolving an unbound one by its constructor (`container.resolve(Foo)`, a routed controller) throws an `Ambiguous class name` error at that resolution instead.
- **Listener and subscriber classes it cannot place** — one its file does not export, or one outside the classes scanned from `modules/` and `shared/`, fails the boot with `UnplaceableRootClassError`, since the container resolves it at runtime and a production build registers only exported classes.
- **Singletons that would capture a request-scoped service** — a singleton class binding whose constructor dependencies reach a request-scoped registration, directly or through transients. See [Singletons and Request-Scoped Services](#singletons-and-request-scoped-services).

Validation is structural — no classes are instantiated. It is fast and has no side effects.

Classes that are **only** resolved via factory bindings are opaque leaves in the graph and are not walked — the factory is responsible for producing a valid instance. Classes that are **only** resolved via direct constructor reference (e.g. controllers wired via `bindController`) are not seeded as graph roots either, listener and subscriber classes apart; their constructor-parameter reachability is checked lazily at first resolution by the resolver, using the same rules as the boot-time validator.

### Common Boot and Resolve Errors

A quick-reference table for the errors you are most likely to see and how to fix them.

| Error message (partial) | Cause | Fix |
| --- | --- | --- |
| `has an unresolvable constructor parameter '…: SomeInterface'` | A class depends on an interface or class that has no binding and no scanned metadata. | Bind the dependency — a module's contract in its service provider, anything else in a module's `register()` — with `container.bind("SomeInterface", SomeImpl)` or `container.singleton(SomeClass, SomeClass)`. |
| `has a required primitive constructor parameter '…: string'` | A class's constructor declares a required `string` / `number` / `boolean` / etc. The container can never auto-inject primitives. | Register a [factory binding](#factory-bindings) that passes the primitive explicitly: `container.bindFactorySingleton(…, (context) => new MyClass(primitiveValue))`. Or mark the parameter optional if `undefined` is valid. |
| `Cannot resolve required primitive parameter '…: string'` | Same shape as above but hit by the resolver — either on a class that was only reached via direct constructor reference (no class binding seeded the walk), or on a method parameter (controller action etc.). | Same remedy for constructor params. For method params, read the primitive from the invoking surface (e.g. `context.request.params.id`) instead of expecting it as an auto-injected argument. |
| `has a required constructor parameter '…' with no declared type annotation` | Typically a required destructured parameter: `constructor({ alpha }: { alpha: string })`. TypeScript erases the inner type shape so the container cannot identify what to inject. | Give the parameter a single declared type (an interface or class), mark it optional, or refactor into individually-typed parameters. |
| `Ambiguous class name 'Foo': multiple classes share this name …` | Two or more classes in `modules/` or `shared/` have the same `.name`. The container cannot disambiguate them when resolving by constructor reference. | Rename one of the colliding classes so its `.name` is unique. |
| `Circular dependency detected in dependency graph: A -> B -> A` | Two or more classes form a construction cycle through their constructors. | Break the cycle — extract a shared abstraction one depends on, invert one of the dependencies, or move the interaction off the construction path (e.g. pass one class into a method on the other, not into its constructor). |
| `Circular dependency detected while resolving services: A -> B -> A` | A service being constructed depends, directly or through other services, on itself — found at resolve time, typically through a factory, which boot-time validation does not walk. | Break the cycle as for the boot-time error above. If the cycle it names does not exist, look for a `context.resolve(...)` a factory left un-awaited — see [What Cycle Detection Cannot See](#what-cycle-detection-cannot-see). |
| `CaptiveDependencyError: Singleton '…' depends on request-scoped '…'` | At boot: a singleton class binding takes a request-scoped service in its constructor, directly or through transients. It would share one request's instance with every later request. | Register the holder request-scoped or transient, or take the service per call — as a method argument, or through a request-scoped facade read inside the method. See [Singletons and Request-Scoped Services](#singletons-and-request-scoped-services). |
| `CaptiveResolutionError: Request-scoped '…' was resolved while singleton '…' is still being built` (or `through a resolver handed out while singleton '…' was being built`) | At resolution: a singleton's factory, or a transient factory it takes, resolved a request-scoped service — during construction, or later through a lazy resolver the factory handed out. | Same remedy as above. A lazy `context.resolve(...)` resolver kept by a singleton may reach singletons and transients, never request-scoped services. |
| `RequestScopedResolutionWithoutStoreError: Request-scoped '…' was resolved with no per-request store while a request scope is active` | Inside a request, a command or a job: `container.resolve(...)` was called with no store, typically `app().container.resolve(...)` in a route closure, and reached a request-scoped service, as the token or as a dependency below it. The instance would be a second one, apart from the one the request shares. | Take the service in the constructor of a class the framework builds for the request (a controller, a middleware, a handler), read it through a [request-scoped facade](./facades-and-helpers.md#request-scoped-facades), or pass the scope's store as `resolve()`'s second argument. |
| `Maximum call stack size exceeded` while resolving a service, or a resolution that never settles | A dependency cycle passing through `context.container.resolve(...)` or a facade read inside a factory, where cycle detection cannot see it. | Resolve the dependency with `context.resolve(...)` so the cycle is reported, then break it — see [What Cycle Detection Cannot See](#what-cycle-detection-cannot-see). |
| `Cannot register a new binding while a factory is executing` | User code inside a factory closure called `container.bind(...)`, `container.bindFactory(...)`, or similar. Factories are for construction only. | Move all binding registrations to a module's `register()` method. |
| `already has a binding for string token '…'` / `… constructor token '…'` | The same token was registered twice. The container does not support silent override. | Remove the duplicate registration; if intentional, use a distinct token. |

---

## Importing from `voltis/container`

The container API is available from `voltis/container`:

```typescript
import type { ServiceContainer } from "voltis/container";
import { Lifetime } from "voltis/container";
import type { ServiceToken } from "voltis/container";
import type { ServiceConstructor } from "voltis/container";
import type { ServiceFactory, FactoryResolutionContext } from "voltis/container";
import { CaptiveDependencyError, CaptiveResolutionError, RequestScopedResolutionWithoutStoreError } from "voltis/container";
```

---

## Notes on Primitive Parameters

Primitive types — `string`, `number`, `boolean`, etc. — are **not** injectable via the container. This applies in both places the container resolves parameters:

- **Constructor parameters.** A required primitive constructor parameter is caught at boot by the graph validator, with an error directing you to register a [factory binding](#factory-bindings) that supplies the primitive explicitly.
- **Method parameters** (controller actions and any other dispatchable surfaces that consume container-resolved arguments). A required primitive method parameter throws at the point of invocation. Controllers should read primitive values from the invoking framework surface instead — e.g. `context.request.params.id` — rather than expecting them as auto-injected method arguments.

Optional primitives are always allowed — the container passes `undefined` for them, which matches the TypeScript declaration.

Example of the recommended shape for a controller action that needs a primitive:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class UserControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        const id = context.request.params.id;   // ← primitive comes from the request, not DI
        return context.response.json({ id: id });
    }
}

export const UserController = bindController(UserControllerDefinition);
```

The `bindController(...)` wrapper is the required final step for every controller — it's what turns the definition class into the action references you pass to the router (`router.get("/users/:id", UserController.show)`). See [Controllers](./controllers.md) for the full pattern.

---

## Notes on Interface-Only Files

TypeScript interfaces are erased at runtime. A file that contains only an interface (no class or value export) produces no class entry in the dependency map. This is expected — interfaces exist only for typing. Always bind their concrete implementations explicitly: a module's contracts in its [service provider](./service-providers.md), any other interface in a module's `register()` method.

---

## A base class of your own with dependencies

Your classes may use inheritance, abstract classes, generics and interfaces as they like. The container's rules apply only to the classes it builds: it reads each one's own constructor, it needs the class exported from a scanned file, and it never reads `.name`.

The first of those matters when a base class of your own takes dependencies. The container reads **only the class's own constructor**, so a subclass that declares no constructor is built with no arguments, and every dependency its parent's constructor names arrives `undefined`:

```typescript
// Illustrative — a base class of the app's own, and a subclass that forgot its constructor
export abstract class ReportHandler extends Handler
{
    public constructor(protected readonly reports: ReportStoreInterface)
    {
        super();
    }
}

export class MonthlyReportHandler extends ReportHandler
{
    // No constructor: the container passes nothing, so this.reports is undefined.
}
```

The subclass declares a constructor naming the dependencies, and passes them to `super(...)`:

```typescript
// Illustrative
export class MonthlyReportHandler extends ReportHandler
{
    public constructor(reports: ReportStoreInterface)
    {
        super(reports);
    }
}
```

The framework's own bases, such as `Handler`, `Controller` and `Listener`, declare no constructor, so a subclass of one names only its own dependencies and calls `super()` with no arguments ([The application layer](./application-layer.md)).

---

## Full Example

The Orders module registers its service provider, which binds its contracts (the `OrdersServiceProvider` shown in [Binding an Interface to a Concrete Class](#binding-an-interface-to-a-concrete-class)), and registers its routes once every module has registered:

```typescript
// modules/Orders/OrdersModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { OrdersServiceProvider } from '@modules/Orders/Infrastructure/Providers/OrdersServiceProvider';
import { registerOrderRoutes } from '@modules/Orders/Interface/Routes/orders.routes';

export class OrdersModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // The provider binds each contract to the class that implements it.
        this.registerServiceProviders(container, [OrdersServiceProvider]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        const router = await container.resolve(Router);
        registerOrderRoutes(router);
    }
}
```

A handler then declares the contract it needs, and the container injects the bound `OrderRepository`:

```typescript
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { PlaceOrderAction } from './PlaceOrderAction';

export class PlaceOrderHandler extends Handler
{
    // Injected automatically by Voltis — no decorator needed.
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        const lines = action.lines.map((line) => OrderLine.create(Sku.create(line.sku), line.quantity, Money.create(line.unitPrice)));
        const order = Order.place(action.customerId, lines);

        this.orders.stage(order);
        await this.commit();

        return order.getId();
    }
}
```

The handler extends the app's shared `Handler` base, which declares no constructor of its own, so the handler's constructor calls `super()` with no arguments ([The application layer](./application-layer.md)).

---

## Framework-provided services

Voltis itself registers a set of injectable services on the container during boot, covering two tiers:

**Framework singletons** are pre-built instances registered directly by the kernel. Services like `Router`, `ConfigRepository`, and `MiddlewareGlobalRegistry` are available in any userland constructor or method parameter by their class name — no explicit binding needed.

**Framework factory services** (added by framework modules — the Database module's lazily-built `DatabaseConnection` is the shipped example) follow the same resolution priority as singletons. They are registered by the framework before userland module registration and support all three lifetimes — singleton, transient, and request-scoped.

In both cases, usage in userland is identical to any other dependency:

```typescript
import { DatabaseConnection } from 'voltis/database';
import { Controller, bindController } from 'voltis/http';

export class ReportControllerDefinition extends Controller
{
    public constructor(
        private readonly connection: DatabaseConnection  // framework factory service
    )
    {
        super();
    }
}

export const ReportController = bindController(ReportControllerDefinition);
```

No explicit `container.bind(...)` is needed in your module's `register()` method. The framework module responsible for that service registers it internally.

> **For framework authors:** all framework injectable services must be registered through the `FrameworkModule` pattern using `container.registerFrameworkSingleton`, `container.registerFrameworkSingletonFactory`, `container.registerFrameworkTransientFactory`, or `container.registerFrameworkRequestScopedFactory`. Always pass an explicit `typeName` string literal — never rely on `constructor.name`, which is mangled by minifiers in production bundles. See the module pattern rules for full details.

---

## Related

- [Facades & Helpers](./facades-and-helpers.md) — the global-access complement to injection: the built-in helper/facade surface, and slot-backed userland facades in both lifetimes — over container-resolved singletons, and over request-scoped services via the ambient request scope.
- [Service Providers](./service-providers.md) — composition-root wiring for a module's interface-to-concrete bindings.
- [Modules](./modules.md) — where `register()` and `boot()` sit in the boot sequence.
- [Module structure](../architecture/module-structure.md) — where a module's contracts live, and where they are bound.
- [The application layer](./application-layer.md) — the handlers and services that take contracts in their constructors, and the commit methods that reach the unit of work.
- [Where state lives](../database/orm/where-state-lives.md) — the database's side of singletons and request-scoped services: why a row or an entity never sits in a singleton, and what a cache may hold.

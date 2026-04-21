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
- Cycles and missing dependencies are detected **at boot**, before any request is served.

The dependency map is cached on disk and only rebuilt when source files change, keeping startup fast even in large applications.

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

    public async boot(container: ServiceContainer): Promise<void>
    {
        // use already-registered services here
    }
}
```

See [Modules](./modules.md) for full lifecycle documentation.

---

## Registering Bindings

### Binding an Interface to a Concrete Class

When a class depends on an **interface** (which TypeScript erases at runtime), you must explicitly bind the interface name to a concrete implementation. Voltis uses the **interface name as a string token**:

```typescript
import { InMemoryOrderRepository } from "@modules/Orders/Infrastructure/Persistence/InMemoryOrderRepository";

export class OrdersModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.bind("OrderRepositoryInterface", InMemoryOrderRepository);
    }
}
```

When any class has a constructor parameter typed as `OrderRepositoryInterface`, Voltis will resolve and inject the bound `InMemoryOrderRepository` automatically.

### Concrete Class Bindings

Concrete classes with no ambiguity can be bound directly using the class constructor as the token:

```typescript
container.bind(EmailService, EmailService);
```

Both string and constructor tokens are valid. For interfaces (which are erased at runtime), string tokens are required.

---

## Service Lifetimes

Every binding has a **lifetime** that controls how instances are created and reused.

### `container.bind()` — Transient

A new instance is created every time the service is resolved. This is the default.

```typescript
container.bind("OrderRepositoryInterface", InMemoryOrderRepository);
container.transient("OrderRepositoryInterface", InMemoryOrderRepository); // identical
```

Use transient for stateless or cheap-to-create services.

### `container.singleton()` — Singleton

One instance is created and then reused for the entire application lifetime.

```typescript
container.singleton("DatabaseConnection", DatabaseConnection);
```

Use singletons for expensive shared resources like database connections, configuration objects, or caches.

### `container.requestScoped()` — Request-Scoped

One instance per HTTP request. All classes resolved during the same request share the same instance. Instances are disposed when the request finishes.

```typescript
container.requestScoped("UnitOfWork", UnitOfWork);
```

Use request-scoped for objects that hold per-request state (e.g. a unit of work tracking database changes within a single request).

---

## Resolving Services

### Automatic Resolution (Recommended)

You rarely resolve services directly. Simply declare what your class needs in its constructor, and Voltis injects it automatically:

```typescript
export class InvoiceService
{
    public constructor(
        private readonly repository: InvoiceRepositoryInterface,
        private readonly mailer: MailServiceInterface
    ) {}
}
```

As long as `InvoiceRepositoryInterface` and `MailServiceInterface` are bound in a module, Voltis resolves the full chain automatically.

### Manual Resolution

You can also resolve directly from the container when you need runtime access, for example inside a module's `boot()` hook:

```typescript
public async boot(container: ServiceContainer): Promise<void>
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
container.has(EmailService);                   // constructor token check
```

Returns `true` if the service has been registered, either as an explicit binding or as a framework-registered instance.

---

## Boot-Time Dependency Graph Validation

Voltis validates the entire dependency graph at boot before accepting any requests. This means:

- Unresolvable dependencies (missing bindings, interfaces with no concrete binding) are **caught immediately** at startup.
- Circular dependencies (`A → B → A`) are detected and reported with a clear chain path.
- You always know your dependency graph is consistent before traffic arrives.

Validation is structural — no classes are instantiated. It is fast and has no side effects.

---

## Importing from `voltis/container`

The container API is available from `voltis/container`:

```typescript
import type { ServiceContainer } from "voltis/container";
import { Lifetime } from "voltis/container";
import type { ServiceToken } from "voltis/container";
import type { ServiceConstructor } from "voltis/container";
```

---

## Notes on Primitive Constructor Parameters

Primitive types — `string`, `number`, `boolean`, etc. — are not injectable via the container. If a class constructor has a primitive parameter, the container skips it (passes `undefined`). Objects that need configuration values should receive them via factory bindings or explicit wiring in `register()`.

---

## Notes on Interface-Only Files

TypeScript interfaces are erased at runtime. A file that contains only an interface (no class or value export) produces no class entry in the dependency map. This is expected — interfaces exist only for typing. Always bind their concrete implementations in a module's `register()` method.

---

## Full Example

```typescript
// modules/Orders/OrdersModule.ts

import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";
import { Router } from "voltis/http";

import { InMemoryOrderRepository } from "./Infrastructure/Persistence/InMemoryOrderRepository";
import { OrderController } from "./Interface/Controllers/OrderController";

export class OrdersModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // Bind the interface → concrete implementation
        container.bind("OrderRepositoryInterface", InMemoryOrderRepository);

        // Register a singleton shared across the whole application
        container.singleton("OrderNotificationService", OrderNotificationService);
    }

    public async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);

        // Register routes for this module
        router.group("/orders", (group) => {
            group.get("/", OrderController.index);
            group.get("/:id", OrderController.show);
            group.post("/", OrderController.store);
        });
    }
}
```

```typescript
// modules/Orders/Application/Services/OrderService.ts

export class OrderService
{
    // Injected automatically by Voltis — no decorator needed
    public constructor(
        private readonly repository: OrderRepositoryInterface
    ) {}

    public async getAll(): Promise<Order[]>
    {
        return this.repository.all();
    }
}
```

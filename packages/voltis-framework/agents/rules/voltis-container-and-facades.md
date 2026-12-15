# Voltis container and facades

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before giving a class a dependency, writing a module's `register()` or `boot()`, binding a contract, or adding a facade. The container works from the source of your classes, and a production build renames every class, so the habits below are what keep an app booting.

## How a dependency arrives

As the app boots, the container reads the TypeScript source under `modules/` and `shared/` and takes each exported class's constructor parameter types from it. There are no decorators, no `reflect-metadata` and no list of tokens: the constructor's types are the declaration.

- **A concrete class needs no binding.** It is built from its own constructor, transient: a new instance each time it is resolved.
- **A contract needs a binding.** An interface does not exist at runtime, so the module's service provider binds the interface's name to the class that implements it.
- **Only the class's own constructor is read.** The framework's bases (`Handler`, `Service`, `Controller`, `Listener`, `Job`, `Command` …) declare none, so a subclass names its own dependencies and calls `super()`. A subclass of a base of your own that takes dependencies declares its constructor and passes them to `super(...)`; without one, they arrive `undefined`.
- **Primitives are never injected.** A required `string`, `number` or `boolean` parameter needs a factory binding.
- **Classes in `node_modules/` are not scanned.** Bind a package's class yourself, usually with a factory.

```ts
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderPricingPolicy } from '@modules/Orders/Domain/Services/OrderPricingPolicy';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { PlaceOrderAction } from './PlaceOrderAction';

export class PlaceOrderHandler extends Handler
{
    public constructor(
        private readonly orders: OrderRepositoryInterface,   // a contract: the class bound to this name
        private readonly pricing: OrderPricingPolicy,        // a concrete class: no binding needed
    )
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        const order = Order.place(action.customerId, this.pricing.totalFor(action.lines));

        this.orders.stage(order);
        await this.commit();

        return order.getId();
    }
}
```

**Why the bound class arrives.** The container keeps each parameter's declared type name. For a parameter typed `OrderRepositoryInterface`, it looks that name up among the string tokens and builds the class bound to it. So the token is the interface's name, spelt exactly, and renaming the interface means renaming its binding. `import type` is right for a contract: the name is read from the source, not from a runtime value.

## Bindings and lifetimes

A module's contracts are bound in its service provider, `Infrastructure/Providers/<Name>ServiceProvider.ts`, as `voltis-app-structure.md` shows. A class that needs a primitive, a setting or a package's object is built by a factory:

```ts
// modules/Orders/Infrastructure/Providers/OrdersServiceProvider.ts
import { config } from 'voltis/config';
import type { ServiceContainer } from 'voltis/container';
import { ServiceProvider } from 'voltis/system';
import { OrderRepository } from '@modules/Orders/Infrastructure/Persistence/OrderRepository';
import { CardPaymentGateway } from '@modules/Orders/Infrastructure/Services/CardPaymentGateway';

export class OrdersServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('OrderRepositoryInterface', OrderRepository);

        // CardPaymentGateway takes its API key as a string, which the container cannot inject.
        container.bindFactorySingleton('PaymentGatewayInterface', () =>
        {
            return new CardPaymentGateway(config.getOrFail<string>('payments.apiKey'));
        });
    }
}
```

| Lifetime | Class binding | Factory binding | Use it for |
| --- | --- | --- | --- |
| Transient (the default) | no binding, or `container.bind(token, Class)` | `container.bindFactory(...)` | Almost everything: handlers, repositories, services with no state. |
| Singleton | `container.singleton(token, Class)` | `container.bindFactorySingleton(...)` | One instance for the process: a client for another system, a cache, a facade's service. |
| Request-scoped | `container.requestScoped(token, Class)` | `container.bindFactoryRequestScoped(...)` | State that belongs to one request, one command run or one job attempt. |

- **A singleton never takes a request-scoped service in its constructor**, directly or through a transient. The boot fails with `CaptiveDependencyError`. Pass the value to a method instead, or make the holder request-scoped.
- **Inside a factory, resolve dependencies with `context.resolve(...)`** from its `FactoryResolutionContext`, and await each one. `context.container.resolve(...)` starts a fresh resolution that cycle detection cannot see.
- **A token is bound once.** A second binding of the same token throws; there is no silent override.

## register() binds, boot() resolves

- **`register(container)` is synchronous and only binds.** Other modules may not have registered yet, so it never calls `container.resolve()`.
- **`boot(container)` runs once every module has registered** and the graph has been checked. Resolve there: the `Router` for routes, a facade's service, anything to warm up. Resolution is async: `await container.resolve(Router)`.
- **The order is** `config()`, `register()`, `events()`, `schedule()`, the graph check, `middleware()`, then `boot()`, each across every module, in the order of the modules' file paths.

## What is checked at boot

Before the server takes a request, the container walks the constructors below every class binding, every listener and subscriber, and every scheduled job. It fails the boot on a missing binding, a circular dependency, a required primitive with no factory, a required parameter with no type, a singleton that reaches a request-scoped service, and a listener or subscriber its file does not export.

A class the container meets only when a request or a command needs it (a controller, a middleware, a command) is checked when it is first resolved, so a wiring mistake below it shows on its first request, not at boot. Open that route once before calling the work done.

## Facades

A facade is a class of static methods over a service, for code that has no constructor to inject into: a route closure, a static method, a config file, glue code. **Application and Domain code takes its dependencies through the constructor**, and so do controllers, middleware, listeners, jobs and commands.

- **Generate one:** `bun voltis create:facade ShippingRates -m Orders --helper` writes `modules/Orders/Interface/Facades/ShippingRates.ts` with `bind()`, `current()` and `reset()`, and the helper `shippingRates()`. `--shared` writes it in `shared/Interface/Facades/`. Replace its TODO service alias with the service, and add statics that each delegate through `current()` on every call. The facade has the service's plain name, with no `Facade` suffix.
- **Register the service as a singleton and bind the facade in `boot()`.** Without `container.singleton(...)` the facade's instance and every injected one are different objects.
- **A request-scoped facade** (`create:facade Visit -m Orders --request-scoped`) fronts a service registered with `container.requestScoped(...)`. Its `bind()` takes a token and the container, `Visit.bind(OrderVisit, container)`, and its reads are async (`await Visit.current()`). A read outside a request, command or job throws `NoActiveRequestScopeError`. Never put a request-scoped service behind a singleton facade.
- **Bind only in `boot()`, or in a test.** Once the server is taking requests, `bind()` and `reset()` throw `SlotSealedError`. A read before the bind throws `GlobalServiceNotBoundError`.

```ts
// modules/Orders/OrdersModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { ShippingRateCalculator } from '@modules/Orders/Application/Services/ShippingRateCalculator';
import { OrdersServiceProvider } from '@modules/Orders/Infrastructure/Providers/OrdersServiceProvider';
import { ShippingRates } from '@modules/Orders/Interface/Facades/ShippingRates';

export class OrdersModule extends Module
{
    public static readonly displayName: string = 'OrdersModule';

    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [OrdersServiceProvider]);

        // One instance, shared by the facade and by every class that injects it.
        container.singleton(ShippingRateCalculator, ShippingRateCalculator);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        ShippingRates.bind(await container.resolve(ShippingRateCalculator));
    }
}
```

### The built-in helpers and facades

| Import | Helper, facade | What it gives |
| --- | --- | --- |
| `voltis/config` | `config()`, `env()` | Settings; `env()` only inside `config/*.ts` and `env.schema.ts`. |
| `voltis/logging` | `log()` | The logger: `log().channel('Orders').info(...)`. |
| `voltis/system` | `app()` | The running `Application`. A last resort, for scripts and bootstrap code. |
| `voltis/hashing`, `voltis/encryption` | `hash()` / `Hash`, `lockbox()` / `Lockbox` | Hashing and encryption. |
| `voltis/datetime` | `clock()`, `now()`, `today()` / `Clock` | The clock, which tests can freeze. |
| `voltis/database` | `db()` / `DB` | The default connection, or a named one with `db('name')`. |
| `voltis/events`, `voltis/queue`, `voltis/mail` | `events()` / `Events`, `queue()` / `Queue`, `mail()` / `Mail` | Dispatching events, queueing jobs, sending mail. |
| `voltis/auth` | `auth()` / `Auth`, `passwords()` / `Passwords`, `emailVerification()` / `EmailVerification`, `magicLinks()` / `MagicLinks` | Any user, from anywhere. The signed-in user is `context.user`, not a facade. |

Each facade's service is also on the container (`HashManager`, `EncryptionManager`, `Logger`, `EventDispatcher`, `QueueManager`, `MailManager`, `AuthManager` …), and both reach the same instance. Inject the class wherever there is a constructor.

## Code that survives a production build

`bun run build` runs `bun voltis build --minify`, which renames classes and functions and bundles the app into one file. The container then finds classes by identity, not by name or path.

- **Export every class the framework finds, by name:** modules, providers, controllers, commands, middleware, listeners, subscribers, jobs, mail classes, and every class the container builds. Use `export class`, never `export default`.
- **Never read `.name` or `constructor.name`** for a lookup, a key, a comparison or a message. In a build, two unrelated classes can both be called `a`.
- **Declare `public static readonly displayName = 'OrderImporter'`** on a class whose name appears in a message or a log line: modules, commands, exceptions, events, value objects. Add `override` where the base declares one, as `Command`, `Job`, `Listener`, `DomainException` and `AppException` do. An error class also sets `this.name` in its constructor.
- **Give each class the container builds a name no other class in `modules/` or `shared/` has.** In development the container finds a class by its name, and two classes of one name are refused as ambiguous there.
- **Never depend on a file's path at runtime** (`import.meta.dir`, `__dirname`): the bundle has none of the source tree.
- **Use string tokens only for contracts.** Bind a class by its reference, `container.singleton(ShippingRateCalculator, ShippingRateCalculator)`.
- **After a change to wiring, run `bun run build`, then start the bundle** with `bun run start` and open the routes the change reaches.

## Mistakes to avoid

- A decorator, `reflect-metadata`, or a parameter list written out as strings.
- `container.resolve()` inside `register()`, or a binding made inside `boot()`, where the boot checks never see it.
- A handler or a service reading a facade instead of taking the service in its constructor.
- `app().container.resolve(...)` in a route closure for a request-scoped service: it throws `RequestScopedResolutionWithoutStoreError`. Use the facade, or make the closure a controller action.
- A singleton facade bound to a class registered nowhere, so the facade and the injected copies hold different state.
- Per-request or per-user data (the current user, a request's results) kept in a singleton's fields.
- A contract bound under a name that is not the interface's exact name.
- A constructor parameter typed `string` with no factory binding.

## Read next

- `../../docs/core-concepts/service-container.md`: bindings, lifetimes, factories, and every boot error with its fix.
- `../../docs/core-concepts/service-providers.md`: where a module's contracts are bound.
- `../../docs/core-concepts/facades-and-helpers.md`: both kinds of facade, binding, and testing with a stub.
- `../../docs/core-concepts/modules.md`: the module's hooks and their order.
- `../../docs/architecture/dependency-injection.md`: how the container reads the source.
- `../../docs/deployment/production-builds.md`: what a build changes, and the export each class needs.

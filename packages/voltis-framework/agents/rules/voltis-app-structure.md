# Voltis app structure

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before creating any file. Voltis finds modules, classes and commands by where they are, and the layers below are how a Voltis app is kept readable as it grows.

## The shape

A Voltis app is domain-driven design and MVC together. Each feature is a **module** in `modules/<Name>/`, roughly one bounded context, and inside it the code is split into **layers**. The model of MVC is the module's `Domain/`, the controller and the view are in its `Interface/`, and `Application/` holds the use cases between them.

A module uses only the layers it needs. There are two ways to build one:

- **Tier 1, a table and a controller.** The controller injects a table repository, changes the rows it hands out, and calls `this.commit()`. No domain classes, no contracts. Use it for data with no rules worth guarding.
- **Tier 2, the domain.** An aggregate root holds the rules. A controller calls a handler, the handler loads the root through a repository contract, asks it to change, stages it and commits. Screens read through a read model that returns DTOs.

A module starts on tier 1 and moves to tier 2 when its data gains rules. Do not start on tier 2 for plain data.

## A module

```tree
modules/Orders/
  OrdersModule.ts                ← found when the app starts; register() and boot()
  Domain/
    Entities/                    ← aggregate roots and entities: Order.ts
    ValueObjects/                ← immutable, self-checking values: OrderTotal.ts
    Events/                      ← domain events, named as past facts: OrderPlaced.ts
    Exceptions/                  ← broken business rules: OrderAlreadyShippedException.ts
    Services/                    ← domain logic that belongs to no one entity
  Application/
    Actions/PlaceOrder/          ← PlaceOrderAction.ts and PlaceOrderHandler.ts
    Queries/GetOrder/            ← GetOrderQuery.ts and GetOrderHandler.ts
    Contracts/                   ← OrderRepositoryInterface.ts, OrderSummaryReadModelInterface.ts
    DTOs/                        ← OrderSummaryDTO.ts
    Services/                    ← application services
    Events/                      ← application events, which other modules hear: OrderPlacedEvent.ts
    Exceptions/                  ← application failures: PaymentDeclinedException.ts
    Listeners/                   ← reactions to events
    Jobs/                        ← background work: SendInvoiceJob.ts
    Mail/                        ← mail classes: OrderConfirmationMail.ts, with Views/ beside them
  Infrastructure/
    Persistence/
      Schema/                    ← table declarations: OrdersTable.ts
      OrderRepository.ts         ← implements OrderRepositoryInterface
      OrderSummaryReadModel.ts   ← implements OrderSummaryReadModelInterface
    Services/                    ← adapters and clients for other systems
    Validation/Rules/            ← custom validation rules
    Providers/                   ← OrdersServiceProvider.ts: binds each contract to its class
  Interface/
    Routes/                      ← orders.routes.ts, and orders.pages.ts for page addresses
    Controllers/                 ← OrderController.ts
    Requests/                    ← StoreOrderRequest.ts, and StoreOrderInput.ts beside it
    Resources/                   ← OrderResource.ts, and OrderJson.ts beside it
    Views/                       ← server-rendered views: OrderInvoiceView.ts
    Middleware/
    Commands/                    ← console commands: ImportOrdersCommand.ts
    Facades/                     ← static facades over the module's services
    Session/                     ← the module's session schema
  resources/                     ← browser code: routes.ts and pages/OrderList.vue
  tests/                         ← the module's tests, *.test.ts
```

`resources/` (lowercase, at the module's root) is browser code. `Interface/Resources/` is server classes that shape JSON. Do not mix them up.

## What each layer may import

Dependencies point inward, toward the domain.

| Layer | May import | Never imports |
| --- | --- | --- |
| `Domain/` | `voltis/domain`, `voltis/exceptions`, `voltis/datetime`, other domain classes | `voltis/database`, `voltis/http`, `voltis/application`, Application, Infrastructure |
| `Application/` | `voltis/application`, `voltis/exceptions`, `voltis/datetime`, `voltis/events`, `voltis/queue`, `voltis/session`, `voltis/mail`, `voltis/view` (in a mail view), `voltis/auth`, its own `Contracts/` (type-only), Domain | `voltis/http`, Infrastructure |
| `Infrastructure/` | `voltis/database`, `voltis/system`, `voltis/container`, `voltis/validation` (in a custom rule), `voltis/auth` (in the users table), Application's contracts and DTOs, Domain | `voltis/http`, Interface |
| `Interface/` | `voltis/http`, `voltis/console`, `voltis/validation`, `voltis/view`, `voltis/session`, the facades, Application, Domain | Infrastructure, apart from tier 1 |
| `resources/` | `voltis/client`, `vue`, `vue-router`, server files that import nothing | every other `voltis/*` path |

**Tier 1 is the one exception:** a controller or command may inject a table repository, and a route, controller or command may import a table's `Schema/` declaration to use the query builder. Nothing else in Infrastructure is reached from Interface.

**Application depends on contracts, never on classes in Infrastructure.** A handler's constructor takes `OrderRepositoryInterface`, and the module's service provider binds that name to `OrderRepository`.

Nothing checks these rules at runtime: an import that breaks one compiles and runs. Keep to them anyway.

## The module's entry

Every module has `<Name>Module.ts` at its root. The app finds it, so no list is edited. `register()` makes bindings and resolves nothing. `boot()` runs once every module has registered, and adds the routes.

```ts
// modules/Orders/OrdersModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { OrdersServiceProvider } from '@modules/Orders/Infrastructure/Providers/OrdersServiceProvider';
import { registerOrdersRoutes } from '@modules/Orders/Interface/Routes/orders.routes';

export class OrdersModule extends Module
{
    public static readonly displayName: string = 'OrdersModule';

    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [OrdersServiceProvider]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        const router = await container.resolve(Router);
        registerOrdersRoutes(router);
    }
}
```

```ts
// modules/Orders/Infrastructure/Providers/OrdersServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { OrderRepository } from '@modules/Orders/Infrastructure/Persistence/OrderRepository';

export class OrdersServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        // The contract's name, as Application/Contracts/ declares it, and the class that implements it.
        container.bind('OrderRepositoryInterface', OrderRepository);
    }
}
```

A tier-1 module needs no provider: a concrete class resolves without a binding.

## shared/

`shared/` holds the bases every module's classes extend (`shared/Domain/`, the repositories in `shared/Infrastructure/Persistence/`, `Handler`, `Job`, `Listener`, `MailMessage` and the others in `shared/Application/`), and code no one module owns: app-wide middleware, the Vue shell and router in `shared/resources/`, and thin contracts several modules use. Its entry is `shared/SharedModule.ts`.

**There are no shared aggregates.** An aggregate several modules need gets a module of its own, and the others refer to it by id.

## Names

- A contract ends in `Interface`, with no `I` prefix: `OrderRepositoryInterface`.
- A DTO ends in `DTO`, and is a `readonly` type with no base class: `OrderSummaryDTO`.
- A domain event is a past fact with no suffix (`OrderPlaced`). An application event ends in `Event` (`OrderPlacedEvent`).
- A table file is `<Name>Table.ts`, exporting a camelCase name over the snake_case SQL name: `OrdersTable.ts` exports `orders` over `'orders'`.
- A read model is `<Name>ReadModel`, the one class name with "Model" in it. Never write a `Model` class for a table.
- Classes take their role as a suffix: `Controller`, `Request`, `Resource`, `View`, `Command`, `Job`, `Mail`, `MailView`, `Rule`, `ServiceProvider`, `Handler`, `Action`, `Query`. A facade takes the service's plain name (`Cart`), with no suffix.
- One class per file, named after the class, and every class is exported by name.

## Imports

Import across folders through the aliases: `@modules/*`, `@shared/*`, `@config/*`, `@bootstrap/*` and `@app/*`. Use a relative path only within one folder. A type a file uses only as a type is imported with `import type`.

## Mistakes to avoid

- A handler importing a class from `Infrastructure/`, or a domain class importing `voltis/database`.
- A contract whose methods take or return a table's rows: it returns a domain object or a DTO.
- A `table()` declared inside a repository: declarations go in `Schema/`, where `schema:validate` reads them.
- A domain event imported by another module: publish it as an application event, and let the other module listen to that.
- An aggregate, or its repository, in `shared/`.
- Browser code under `resources/` importing a server file that imports `voltis/*`, `config/` or `.env`.
- A class the framework must find (a module, controller, command, job, listener, mail class) that is not exported.

## Read next

- `../../docs/architecture/module-structure.md`: the module's tree, the tiers, and where contracts are bound.
- `../../docs/architecture/ddd-and-mvc.md`: why the layers are what they are.
- `../../docs/getting-started/project-structure.md`: the app's top level, file by file.
- `../../docs/console/generators.md`: the `create:*` commands and what each writes.

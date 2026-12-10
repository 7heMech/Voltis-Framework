# Module structure

A module keeps its code in layers, one folder each: `Domain/` for the business rules, `Application/` for the use cases, `Infrastructure/` for the technology, and `Interface/` for the ways in — HTTP and the console. Dependencies point inward, toward the domain: a controller calls a handler, a handler changes domain objects and stages them through a contract, and the infrastructure implements that contract. The structure is an MVC and DDD hybrid: the domain model is the M, controllers and routes the C, and the V is what a controller returns: a [view](../views/index.md) rendered to HTML on the server, or a JSON response shaped by a resource, which a [Vue front end](../frontend/index.md) reads.

Not every module fills every layer. Voltis offers two ways to persist data, and a module picks one per table: a **table repository** (tier 1) hands out the table's rows themselves, for a controller to read and write directly, and an **aggregate repository** (tier 2) maps rows to domain objects behind a contract ([ORM](../database/orm/index.md)). Tier 1 is the default; a module moves to tier 2 when its rules earn the extra layers. Both are first-class: tier 2 adds structure where rules need it, not correctness that tier 1 lacks.

This page is the reference for what goes in each layer, which layer may import which, where contracts live and are bound, and how modules share. The ideas behind the structure, MVC and domain-driven design, are explained from the start on [Domain-driven design and MVC](./ddd-and-mvc.md). The app around the modules is on [Project structure](../getting-started/project-structure.md), and the `Module` class and its hooks are on [Modules](../core-concepts/modules.md).

---

## A module's tree

The Orders module is a tier-2 module that fills every layer. The tree lists the folders a module commonly holds, with the files Orders has in them:

```tree
modules/Orders/
  OrdersModule.ts                       ← the module entry point, discovered at boot
  config/                               ← the module's config defaults, returned from its config() hook
  Domain/
    Entities/                           ← aggregate roots and the entities they own
      Order.ts
      OrderLine.ts
    ValueObjects/                       ← immutable values that validate themselves
      Sku.ts
      Money.ts
    Events/OrderPlaced.ts               ← domain events the roots record
    Exceptions/
      EmptyOrderException.ts            ← business-rule violations
      InvalidOrderLineException.ts
    Services/                           ← pure domain logic that fits no single entity
      OrderCreditPolicy.ts
  Application/
    Actions/PlaceOrder/
      PlaceOrderAction.ts               ← an intent to change state
      PlaceOrderHandler.ts              ← carries it out, then commits
    Queries/GetCustomerOrders/
      GetCustomerOrdersQuery.ts         ← a request to read state
      GetCustomerOrdersHandler.ts       ← answers it with DTOs
    Contracts/
      OrderRepositoryInterface.ts       ← what the use cases need, as interfaces
      OrderSummaryReadModelInterface.ts
    DTOs/OrderSummaryDTO.ts             ← readonly data shapes, no behaviour
    Events/
      OrderPlacedEvent.ts               ← application events: what other modules may hear
      OrdersPublisher.ts                ← declares the domain events the module makes public
    Listeners/ReserveStock.ts           ← listeners and subscribers, reacting to events
    Services/                           ← application services
    Exceptions/                         ← application-layer failures
    Jobs/                               ← queued work, with its exception handlers in Exceptions/
    Mail/
      OrderConfirmationMail.ts          ← mail classes: one kind of email the module sends
      Views/
        OrderConfirmationMailView.ts    ← mail views: an email's HTML body
        Layouts/                        ← the module's own mail layouts
        Components/                     ← the module's own mail components
  Infrastructure/
    Persistence/
      Schema/                           ← the table() declarations
        OrdersTable.ts
        OrderLinesTable.ts
      OrderRepository.ts                ← implements OrderRepositoryInterface
      OrderSummaryReadModel.ts          ← implements OrderSummaryReadModelInterface
      InMemoryOrderRepository.ts        ← an in-memory implementation, for a handler's unit test
    Services/                           ← adapters, clients and exporters
    Validation/Rules/                   ← the module's own validation rules
    Providers/OrdersServiceProvider.ts  ← binds each contract to its implementation
  Interface/
    Controllers/
      OrderController.ts                ← calls the handlers
      Exceptions/                       ← the controllers' exception handlers
    Requests/
      PlaceOrderRequest.ts              ← validates the body
      PlaceOrderInput.ts                ← the plain type of what a page sends, read by both sides
    Routes/
      orders.routes.ts
      orders.pages.ts                   ← the pages' addresses, read by both sides
    Resources/                          ← shape API responses
      OrderSummaryResource.ts
      OrderSummaryJson.ts               ← the plain type of the JSON it sends, read by both sides
    Commands/                           ← console commands
    Middleware/
    Facades/
    Session/                            ← the values the module keeps in the session
    Exceptions/                         ← module-scoped exception handlers
    Views/                              ← server-rendered pages and their components
      Components/                       ← pieces several of its pages place
  resources/                            ← the module's browser code: Vue pages and components
    routes.ts                           ← its pages, for the Vue router
    pages/
    components/                         ← Vue components its pages share
    assets/                             ← files its pages import, which Vite builds
```

**`resources/` is everything the browser runs; `Interface/Views/` is everything the server renders.** A module can have either, or both: a module of a Vue app has `resources/` and often no `Interface/Views/`, and a module of a server-rendered app may have no `.vue` file. Nothing under a `resources/` folder is scanned for the server's classes, bundled into the server or served by its path; it reaches the browser only through Vite's build. `resources/` is not `Interface/Resources/`, which holds the API resources that shape JSON. The files the browser reads from `Interface/` too, a page's address and a plain JSON or input type, import nothing ([What browser code may import](../frontend/browser-and-server-code.md)).

A tier-1 module needs far less. The Blog module persists its tables through a table repository, injected straight into its controller, so it has no domain classes, contracts or provider:

```tree
modules/Blog/
  BlogModule.ts
  Application/
    Exceptions/PostSlugTakenException.ts
  Infrastructure/
    Persistence/
      Schema/
        PostsTable.ts
        CommentsTable.ts
        TagsTable.ts
        PostTagsTable.ts
      PostRepository.ts
  Interface/
    Controllers/PostController.ts
    Requests/
      StorePostRequest.ts
      UpdatePostRequest.ts
    Resources/PostResource.ts
    Routes/blog.routes.ts
```

The example app's `modules/Calendar/` (`apps/example-app/modules/Calendar/`) is the same tree populated, every layer included.

---

## The layers

### `Domain/` — the business rules

Entities, aggregate roots, value objects, domain events, domain exceptions and domain services: the module's rules in plain TypeScript, with no IO and nothing from the database or HTTP. An aggregate root guards the rules that span the entities it owns, so code outside reaches them only through it. The classes and their conventions are on [The domain model](../core-concepts/domain-model.md), and domain exceptions on [Domain exceptions](../core-concepts/domain-exceptions.md).

### `Application/` — the use cases

What the module does, one use case at a time:

- **An action** is an intent to change state, in `Actions/<Name>/`: `PlaceOrderAction` beside `PlaceOrderHandler`, which carries it out, stages what changed and calls `this.commit()`. A handler returns at most what its caller needs to refer to the change, such as the new id.
- **A query** is a request to read state, in `Queries/<Name>/`: `GetCustomerOrdersQuery` beside `GetCustomerOrdersHandler`, which answers it with DTOs, typically from a read model. A query changes nothing.
- **An application service**, in `Services/`, coordinates work that is not one action or query: orchestration several handlers share, or the state one request holds.
- **Contracts**, in `Contracts/`, are the interfaces the layer depends on ([below](#contracts-belong-to-the-application-layer)).
- **DTOs**, in `DTOs/`, are `readonly` interfaces or types that carry data out of the layer, with no base class and no behaviour.
- **Application events**, in `Events/`, say that something happened in the application, and are what other modules listen to. A **publisher** beside them declares the domain events the module makes public ([Events between modules](#events-between-modules)).
- **Listeners and subscribers**, in `Listeners/`, react to events, each wired in the module's `events()` hook ([Events](../events/index.md)).
- **Application exceptions**, in `Exceptions/`, extend `AppException` from `voltis/exceptions`: a use case that cannot proceed, such as a slug already taken.
- **Jobs**, in `Jobs/`, are work the queue runs outside the request that asks for it, such as booking an order's delivery with a courier. Each extends the app's shared `Job` base and is named `<Name>Job`, and a job's own exception handlers sit in `Jobs/Exceptions/`, since a job in this layer cannot import `Interface/` ([Jobs](../queue/jobs.md)). The jobs a module runs on a timetable are declared in its `schedule()` hook ([Scheduling](../queue/scheduling.md)).
- **Mail classes**, in `Mail/`, each describe one kind of email the module sends, such as `OrderConfirmationMail`, and extend the app's shared `MailMessage`. A mail class's HTML body is a mail view, in `Mail/Views/`, named `<Name>MailView`, with the module's own mail layouts and components in `Mail/Views/Layouts/` and `Mail/Views/Components/` when it has any. Mail is sent from handlers, listeners and jobs, which cannot import `Interface/`, so a module's mail lives in this layer, beside them ([Mail classes](../mail/mail-classes.md), [Mail views](../mail/mail-views.md)).

Handlers, services and jobs extend the app's shared bases and carry the commit methods ([The application layer](../core-concepts/application-layer.md)).

### `Infrastructure/` — the technology

The technology the use cases rely on, and the wiring that connects it to them:

- **`Persistence/Schema/`** holds the module's `table()` declarations, one per file, and is the one place its tables are declared ([Schema](../database/schema/index.md)).
- **`Persistence/`** holds the repositories and read models over those tables.
- **`Services/`** holds adapters, clients and exporters for other systems, named by their role: `GoogleCalendarAdapter`, `IcsFileExporter`.
- **`Validation/Rules/`** holds the module's own validation rules, which often depend on services of this layer, such as an address lookup ([Custom rules](../validation/custom-rules.md)).
- **`Providers/`** holds the module's service provider, which binds each contract to the class that implements it ([below](#where-contracts-are-bound)).

### `Interface/` — the ways in

How the outside world reaches the module: controllers, routes, form requests, resources, console commands, middleware, facades and exception handlers, the module's server-rendered pages, in `Views/`, with their components in `Views/Components/` ([Views](../views/index.md)), and the module's [session schemas](../session/schemas.md), in `Session/`: the session is a request's, so only this layer reads it. The console is an interface like HTTP, so commands live here too. An interface class validates its input, calls a handler or a repository, and shapes the response; the rules it relies on live further in.

---

## Which layer may import which

Each arrow points from a layer to a layer it may import. The dotted arrow is the tier-1 path, described below the table.

```mermaid
flowchart LR
  Interface --> Application --> Domain
  Infrastructure -->|"implements its contracts"| Application
  Infrastructure -->|"maps rows to and from domain objects"| Domain
  Interface -.->|"tier 1 only: a table repository or a Schema/ declaration"| Infrastructure
```

| Layer | Builds on | Never imports |
|---|---|---|
| `Domain/` | `voltis/domain`, `voltis/exceptions` (`DomainException`), `voltis/datetime` | `voltis/database`, `voltis/http`, `voltis/application`, `voltis/session`, `voltis/mail`, `voltis/auth`, the Application and Infrastructure layers |
| `Application/` | `voltis/application`, `voltis/exceptions` (`AppException`), `voltis/events` (`EventDispatcher`, when injected, and the registrars' types), `voltis/session` (`SessionManager`, when injected, and the session's events, to listen to), `voltis/mail` (`MailManager`, when injected; `MailView`, `text` and `MailAttachment` in a mail class or a mail view; the mail events, to listen to), `voltis/view` (`html`, in a mail view), `voltis/auth` (`AuthManager`, `PasswordManager`, `EmailVerifier` and `MagicLinkManager`, when injected; the auth events, to listen to; the bases an auth mail class extends) | the Infrastructure layer: it depends on its own contracts, which Infrastructure implements |
| `Infrastructure/` | `voltis/database`, `voltis/auth` (`userColumns()`, in the users table's declaration) | `voltis/http`, the Interface layer |
| `Interface/` | `voltis/http`, `voltis/console`, `voltis/validation`, `voltis/events` (the `Events` facade, `events()`), `voltis/session` (`SessionSchema`, `SessionMiddleware`, `SessionLockMiddleware`), `voltis/mail` (`MailManager`, when injected into a controller or a command, and the `Mail` facade and `mail()` in a route closure), `voltis/auth` (the `Auth`, `Passwords`, `EmailVerification` and `MagicLinks` facades and their helpers, and the middleware that load and require the signed-in user) | the Infrastructure layer, apart from the tier-1 path |

**The tier-1 path.** On tier 1 a controller works on a table directly, so the Interface layer may reach into Infrastructure only for a table repository, which a controller or command injects, and for a table's `Schema/` declaration, which a route, controller or command imports to use the query builder, and a resource imports to type its input by the table's row. Everything else in Infrastructure stays out of reach.

**Why inward.** Each layer then changes for its own reasons. The domain's rules never move because a table gained a column or a route changed its path; a use case is written against what it needs, not against how a database provides it; and swapping an implementation — a database-backed read model for an in-memory one — touches one binding, never the handler.

**The framework does not check these rules.** They are conventions: an import that breaks one compiles and runs. Hold them in review.

---

## Tier 1 and tier 2 through the layers

**Tier 1** is a table, its repository and a controller. The controller injects the table repository, reads and changes the rows it hands out, stages them, and commits:

```
Route → Controller → PostRepository (find, make, stage) → this.commit() → the unit of work → PostgreSQL
```

No contract, provider binding or domain class is involved: a concrete class needs no binding, so `BlogModule.register()` binds nothing. The rows a table repository hands out are tracked objects owned by their request — usable in that request only — not plain data ([Table repositories](../database/orm/table-repositories.md)).

**Tier 2** puts the module's rules in domain objects. The controller calls a handler; the handler builds or loads an aggregate root through its repository's contract, asks it to change, stages it and commits; screens read through a read model:

```
Route → Controller → PlaceOrderHandler → Order.place(...) → orders.stage(order) → this.commit() → …
Route → Controller → GetCustomerOrdersHandler → OrderSummaryReadModel → DTOs
```

The aggregate repository maps each row to its root and back ([Aggregate repositories](../database/orm/aggregate-repositories.md)).

The query builder works on both tiers: a controller or a read model can query with `db().from(...)` at any time, and a builder statement runs at once at its terminal, such as `get()` or `execute()`: it is never staged, and it joins a transaction open around it, such as the one `transactional()` opens, like any other `db()` work ([Query builder](../database/query-builder/index.md), [Transactions](../database/transactions.md#ambient-participation--everything-inside-joins)).

### Promoting a module to tier 2

A module starts on tier 1 and moves to tier 2 when its data carries rules worth guarding. What changes:

- **The domain classes are added:** an aggregate root over the table's row, with value objects and the entities it owns, in `Domain/`, each made through `create()` or a domain verb and `reconstitute()`.
- **The repository changes base**, from the shared `TableRepository` to the shared `AggregateRepository`, and gains `toDomain()` and `toRow()`, with `parts` for the entities the root owns.
- **The writes move into handlers.** The controller's `make()`, edits and `this.commit()` become an action and its handler; the controller calls the handler.
- **The reads that need relations move** to a read model or the query builder: an aggregate repository has no relations, no `with()` and no `make()` or `persisted()`.
- **A contract is added and bound.** The handler depends on the repository's contract in `Application/Contracts/`, and the module's service provider binds it to the repository.

What does not change: the table and its declaration, the routes, and how the unit of work writes — still staged objects, written by `this.commit()`. The compiler points at most of what has to move: a `with()` or a `make()` left on the promoted repository no longer compiles. The guided walk from one tier to the other is [Building a module](../database/orm/building-a-module.md).

---

## Events between modules

A module's domain events stay inside it. What other modules may import and listen to is its application events, which are its public contract: `events.publish(OrderPlaced, OrderPlacedEvent)` turns one into the other once the commit that wrote the aggregate has stood.

- **The names keep them apart.** A domain event is a plain past-tense fact, `OrderPlaced`, in `Domain/Events/`. An application event has an `Event` suffix, `OrderPlacedEvent`, in `Application/Events/`.
- **The dependency points at the announcing module.** Loyalty imports `OrderPlacedEvent`, and Orders imports nothing of Loyalty.
- **A module wires its own reactions,** in its `events()` hook, never in `config/*.ts`.
- **It is a convention.** As with the layer rules, nothing refuses a listener of another module's domain event.

See [Events — Publishing](../events/publishing.md).

---

## Aggregates belong to a module

An aggregate — its root, the entities it owns, and its repository — belongs to the one module whose rules it carries: the root in that module's `Domain/Entities/`, the repository in its `Infrastructure/Persistence/`, and the repository's contract in its `Application/Contracts/`. There are no shared aggregates.

- **Why.** An aggregate is a consistency boundary: one owner holds its rules and is the only code that changes it. Shared between modules, it would have no single owner, and its rules would spread into every module that touched it.
- **A root refers to another module's aggregate by its id, never the aggregate itself.** An order holds its customer's id; the customer belongs to the Accounts module:

  ```typescript
  // Illustrative — the fields of Order, in modules/Orders/Domain/Entities/Order.ts
  private constructor(
      identity: Identity<string>,
      private readonly customerId: number,   // the customer's id, not the customer
      private status: OrderStatus,
      private readonly lines: OrderLine[],
  )
  ```

- **An aggregate several modules need gets a module of its own.** Stock is a `Catalogue` module's aggregate, `StockItem`. Orders reserves stock by calling Catalogue's application service, `StockReservations`, injected into its handler, and never touches a stock item itself, so the rules about what can be reserved stay in Catalogue ([Aggregate repositories](../database/orm/aggregate-repositories.md) has both modules' code, under *One aggregate per transaction*):

  ```typescript
  // Illustrative — PlaceOrderHandler, also injecting Catalogue's StockReservations as this.stock
  await this.stock.reserve(action.lines);   // Catalogue changes and stages its stock items
  this.orders.stage(order);

  await this.commit();                      // the order, its lines and the stock, in one transaction
  ```

  The dependency runs one way: Orders depends on Catalogue's service, and Catalogue knows nothing of orders.

- **What `shared/` holds instead.** The base classes every module's classes extend — `shared/Domain/AggregateRoot.ts` is the class a root extends, not an aggregate — app-wide wiring such as middleware, the tables no single module owns, and thin contracts several modules depend on ([App-wide contracts](#app-wide-contracts)).
- **A shared table is still fine.** A table no single module owns is declared in `shared/Infrastructure/Persistence/Schema/`, and a table repository in `shared/Infrastructure/Persistence/` reads and writes its rows: `bun voltis create:repository AuditLog --shared --table=audit-log`. A table one module owns is declared once, in that module; another module that needs it imports that declaration, as `OrdersTable.ts` imports Accounts' `users` for its foreign key.
- **`--aggregate` refuses `--shared`**, since the shared tree holds no aggregate root for the repository to map ([Generators — When a generator refuses](../console/generators.md#when-a-generator-refuses)).

---

## Contracts belong to the Application layer

A contract is the interface a repository, a read model or a service implements. A module keeps its contracts in `Application/Contracts/`, beside the handlers and services that depend on them, while the classes that implement them live in `Infrastructure/`. The handler asks for the contract; the container injects the bound implementation:

```typescript
// modules/Orders/Application/Queries/GetCustomerOrders/GetCustomerOrdersHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { OrderSummaryDTO } from '@modules/Orders/Application/DTOs/OrderSummaryDTO';
import type { OrderSummaryReadModelInterface } from '@modules/Orders/Application/Contracts/OrderSummaryReadModelInterface';
import type { GetCustomerOrdersQuery } from './GetCustomerOrdersQuery';

/** Answers a GetCustomerOrdersQuery from the orders read model. */
export class GetCustomerOrdersHandler extends Handler
{
    public constructor(private readonly orderSummaries: OrderSummaryReadModelInterface)
    {
        super();
    }

    public async handle(query: GetCustomerOrdersQuery): Promise<readonly OrderSummaryDTO[]>
    {
        return await this.orderSummaries.forCustomer(query.customerId);
    }
}
```

- **Why here.** A contract states what a use case needs, so it belongs to the layer that uses it. Every dependency between the two layers then points one way: Application depends on its own contracts and never imports `Infrastructure/`, while Infrastructure implements those contracts and imports the types they name, such as the DTOs a read model returns. A unit test hands the handler an in-memory implementation, and a database-backed one replaces an in-memory one by changing one binding; the handler never changes.
- **A contract speaks its caller's language.** Its methods take and return domain types and Application DTOs, never the database layer's types — a row type, a query builder — so it stays a contract rather than a mirror of one implementation.
- **A repository's contract does not restate the repository's verbs.** It extends `AggregateRepositoryContract` from `voltis/application`, which declares `find()`, `findOrFail()`, `findMany()`, `stage()`, `remove()` and `unstage()`, and adds only the module's own finders. Declaring `implements OrderRepositoryInterface` on the repository has the compiler check that it writes them:

  ```typescript
  // modules/Orders/Application/Contracts/OrderRepositoryInterface.ts
  import type { AggregateRepositoryContract } from 'voltis/application';
  import type { Order } from '@modules/Orders/Domain/Entities/Order';

  export interface OrderRepositoryInterface extends AggregateRepositoryContract<Order>
  {
      findForCustomer(customerId: number): Promise<readonly Order[]>;
  }
  ```

  What the contract leaves out, its key types, and the verbs a table's options add are on [Aggregate repositories](../database/orm/aggregate-repositories.md).

- **A tier-1 controller needs no contract.** It injects its table repository directly: a table repository hands out the table's own rows, with no domain behind them to protect.
- **Contracts are named with an `Interface` suffix**, never an `I` prefix: `OrderRepositoryInterface`, `OrderSummaryReadModelInterface`.

---

## Where contracts are bound

By convention, a feature module binds its contracts in its service provider, `Infrastructure/Providers/<Name>ServiceProvider.ts`: one line per contract, naming the contract and the class that implements it. TypeScript erases interfaces, so the contract's name, as a string, is the token, and a constructor parameter typed to the contract resolves through it:

```typescript
// modules/Orders/Infrastructure/Providers/OrdersServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { OrderRepository } from '@modules/Orders/Infrastructure/Persistence/OrderRepository';
import { OrderSummaryReadModel } from '@modules/Orders/Infrastructure/Persistence/OrderSummaryReadModel';

// The module's composition root: one binding per contract the Application layer depends on.
export class OrdersServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('OrderRepositoryInterface', OrderRepository);
        container.bind('OrderSummaryReadModelInterface', OrderSummaryReadModel);
    }
}
```

The module class registers the provider in `register()` and boots it in `boot()`, and binds no contract itself:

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

The provider is the one place that names both a contract and its implementation, so the Application layer never imports Infrastructure to be wired. A concrete class — a handler, a controller, a table repository — needs no binding at all: the container builds it from its constructor ([Service providers](../core-concepts/service-providers.md), [Service container](../core-concepts/service-container.md)).

---

## App-wide contracts

A contract several modules depend on can live in `shared/` or in a module of its own, and which to use is a choice, made by how much the capability owns:

- **A thin contract can go in `shared/`.** One interface and one adapter, with no rules or data of their own — a payment gateway that only wraps a payment provider's client, say — fit `shared/Application/Contracts/`, with the implementation in `shared/Infrastructure/Services/`. The shared module's `register()`, in `shared/SharedModule.ts`, binds the two, as a module's service provider does for its own contracts, and a module's handler imports the contract as `@shared/Application/Contracts/PaymentGatewayInterface`.
- **A capability with substance gets a module of its own.** Once it has rules or data of its own — refunds, a record of every payment, retries, its own settings — it is a module like any other (`modules/Payments/`). Other modules depend on the contracts in its `Application/Contracts/`, or on its application services. A shared contract that grows can move into a module of its own: its consumers change only the import path.
- **Either way, a consuming module depends only on the contract or service,** never on the providing module's Domain or Infrastructure, and the provider binds its own contracts. Keep dependencies between modules one-way: if `Orders` depends on `Payments`, `Payments` does not depend on `Orders`.
- **The shared folders are optional.** A new app has no `shared/Application/Contracts/` or `shared/Infrastructure/Services/`; an app creates them with its first shared contract.
- **An aggregate's repository contract never lives in `shared/`.** The aggregate belongs to one module, so its repository's contract lives in that module's `Application/Contracts/`.
- **Sending email needs no contract of the app's own.** The framework's Mail module sends it: a module writes its mail classes and injects `MailManager` ([Mail](../mail/index.md)). Mail shared by several modules — a layout, a component, the app's `MailMessage` base — lives in `shared/Application/Mail/`.

A thin contract, bound in the shared module:

```typescript
// shared/Application/Contracts/PaymentGatewayInterface.ts
export interface PaymentGatewayInterface
{
    createPayment(amountInMinorUnits: number, currency: string): Promise<string>;
}
```

```typescript
// Illustrative — shared/SharedModule.ts, with StripePaymentGateway in shared/Infrastructure/Services/
public register(container: ServiceContainer): void
{
    container.bind('PaymentGatewayInterface', StripePaymentGateway);
}
```

An adapter whose client needs settings, such as an API key, is built in a factory binding instead ([Service container — Bind your own interface to a third-party adapter](../core-concepts/service-container.md#3-bind-your-own-interface-to-a-third-party-adapter)).

---

## The kinds of service

"Service" names a different thing in each layer that has one:

| Kind | Lives in | Is | Example |
|---|---|---|---|
| Domain service | `Domain/Services/` | Pure business logic over domain types that belongs on no single entity or value object. No IO, no commit, nothing from `voltis/application`. | `CalendarEventConflictChecker` |
| Application service | `Application/Services/` | Coordination that is not one action or query: orchestration several handlers share, or the state one request holds. Extends the shared `Service` and carries the commit methods. | `StockReservations`, `CalendarVisit` |
| Infrastructure service | `Infrastructure/Services/` | An adapter, client or exporter for something outside the process, often implementing a contract. | `GoogleCalendarAdapter`, `IcsFileExporter` |

A domain service is named by its role (`CalendarAvailabilityCalculator`, `CalendarReschedulingPolicy`), never a generic `CalendarDomainService`. [The domain model — Domain services](../core-concepts/domain-model.md#domain-services) shows one, and how a handler calls it.

---

## Two meanings of "interface"

The word names two unrelated things, and the structure keeps them apart:

- **The `Interface/` layer** is the edge of the module: its controllers, routes, requests, resources, commands, middleware and session schemas.
- **A TypeScript `interface`** used as a contract — `OrderRepositoryInterface` — lives in `Application/Contracts/`, not in `Interface/`. Its `Interface` suffix says what it is, not where it lives.

---

## Actions and console commands

"Command" means one thing in a Voltis app: a console command, in `Interface/Commands/`, extending the shared `ConsoleCommand`. An intent to change state is an **action**, in `Application/Actions/<Name>/`, carried out by its handler. Keeping the words apart keeps the layers apart: a console command is an interface, like a controller, and it delegates to the same handlers a controller calls. A **job**, in `Application/Jobs/`, is neither: it is application work the queue runs later, not a way in.

```tree
Interface/Commands/ImportOrdersCommand.ts   ← reads a file from the command line
Application/Actions/PlaceOrder/             ← the state change it asks for
```

---

## The generators

The `create:*` commands write a file into its layer:

| File | Generator |
|---|---|
| `Infrastructure/Persistence/Schema/<Name>Table.ts` | `bun voltis create:table` |
| `Infrastructure/Persistence/<Name>Repository.ts` | `bun voltis create:repository` — a table repository, or with `--aggregate` an aggregate repository |
| `Interface/Controllers/<Name>Controller.ts` | `bun voltis create:controller` |
| `Interface/Requests/<Name>Request.ts` | `bun voltis create:request` |
| `Interface/Resources/<Name>Resource.ts` | `bun voltis create:resource` |
| `Interface/Middleware/<Name>Middleware.ts` | `bun voltis create:middleware` |
| `Interface/Facades/<Name>.ts` | `bun voltis create:facade` |
| `Interface/Commands/<Name>Command.ts` | `bun voltis create:command` |

`create:repository --aggregate` prints the steps that follow: creating the root and declaring the contract in `Application/Contracts/` while their files are missing, the mapping, binding the contract in the service provider, and injecting it. The options, output and refusals of every generator are on [Generators](../console/generators.md).

Generators for the other files — actions and queries with their handlers, contracts, read models, DTOs, domain files, events, listeners, subscribers, publishers, jobs and application services — and a `create:module` that writes a module's folders are *Not yet implemented*. Until they exist, write those files by hand, each in the folder the tree above gives it:

- **The module and its tier-2 files:** [Building a module](../database/orm/building-a-module.md) writes a module from its entry file to its root, contract, actions and handlers, read model, DTOs and service provider.
- **The Domain layer:** [The domain model](../core-concepts/domain-model.md) shows entities, aggregate roots, value objects, domain events and domain services, and [Domain and Application Exceptions](../core-concepts/domain-exceptions.md) both kinds of exception.
- **The Application layer:** [The application layer](../core-concepts/application-layer.md) shows handlers, application services and DTOs, [Events](../events/index.md) listeners, subscribers and publishers, [Jobs](../queue/jobs.md) jobs, and [Mail classes](../mail/mail-classes.md) mail classes.

---

## What to watch

- **The layer rules are conventions.** Nothing refuses an Application file that imports a repository class, or a domain entity that imports `voltis/database`; the code compiles and runs, and the layer it reaches into is coupled to it from then on.
- **A contract that returns rows is a mirror, not a contract.** A method typed `Promise<MutableRow<typeof orders>>` ties every handler to the table; return the root or a DTO.
- **Declare an option's verb on a contract only when the table has the option.** `restore()`, `versionOf()` and `expectVersion()` are compile errors on a repository whose table lacks the option, but that check does not reach through a contract, so a call there is refused at run time ([Aggregate repositories](../database/orm/aggregate-repositories.md)).
- **A row or an entity belongs to its request.** A tier-1 controller's rows and a handler's roots are usable only in the request that loaded them, so neither goes into a singleton's field or a cache: keep the values you need, or a row's plain copy from `copyOf()` ([Where state lives](../database/orm/where-state-lives.md)).
- **An aggregate in `shared/` has no owner.** Give it a module of its own, and let the others refer to it by id.

---

## Related

- [Domain-driven design and MVC](./ddd-and-mvc.md) — the ideas behind the layers: what MVC and domain-driven design are, and how each maps onto a module.
- [Project structure](../getting-started/project-structure.md) — the app around the modules: `bootstrap/`, `config/`, `shared/` and what a new app starts with.
- [Modules](../core-concepts/modules.md) — the `Module` class, its `register()` / `boot()` hooks, discovery and service providers.
- [Views](../views/index.md) — the server-rendered pages under a module's `Interface/Views/`.
- [The front end](../frontend/index.md) — the browser code under a module's `resources/` folder.
- [The domain model](../core-concepts/domain-model.md) — the classes the Domain layer is written with.
- [The application layer](../core-concepts/application-layer.md) — handlers, application services and the commit methods.
- [Events](../events/index.md) — application and domain events, listeners, and how modules react to each other.
- [Jobs and Queues](../queue/index.md) — the jobs in a module's `Application/Jobs/`, how they are queued and run, and its `schedule()` hook.
- [ORM](../database/orm/index.md) — the two tiers, table repositories and aggregate repositories, and the unit of work behind them.
- [Service providers](../core-concepts/service-providers.md) — the class a module's contracts are bound in.
- [Generators](../console/generators.md) — every `create:*` command, with its options, output and refusals.
- [Building a module](../database/orm/building-a-module.md) — the guided build: a module on tier 1, then promoted to tier 2, with every file written by hand where no generator exists.
- [Sessions](../session/index.md) — the session a module's `Interface/` layer reads, and the schemas in its `Interface/Session/`.
- [Mail](../mail/index.md) — the mail classes and mail views in a module's `Application/Mail/`, and the shared ones in `shared/Application/Mail/`.

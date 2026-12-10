# Domain-driven design and MVC

A Voltis app is built on two ideas, used together:

- **MVC** (model, view, controller) gives a request its path. A route reaches a controller, the controller asks the model to do the work, and it answers with a view.
- **Domain-driven design** (DDD) gives the model its shape. The business rules live in plain classes, named in the business's own words, grouped into modules, and kept apart from the database and from HTTP.

Most web frameworks teach MVC alone, so domain-driven design may be new to you. This page explains both from the start, shows where each part lives in a Voltis app, and says how much of it an app needs. It teaches the ideas and maps them to folders; the pages it links to hold the detail of each class.

**Most of the domain-driven part is opt-in.** A module can be plain MVC over its tables, which is the default, and add the domain building blocks only when its data has rules worth guarding ([below](#you-may-not-need-the-domain-layer)).

---

## The two ideas, and how they fit

MVC describes the **edge** of the app: how a request comes in and how an answer goes out. Domain-driven design describes the **inside**: where the rules live and how they are organised. One does not replace the other. In a Voltis module the controller and the view sit in the `Interface/` layer, and what MVC calls the model is spread over the layers behind it, with the business rules at the centre:

```mermaid
flowchart LR
  browser(["Browser"])

  subgraph interface["Interface/ — the controller and the view"]
    route["Route"]
    controller["Controller"]
    view["View or resource"]
  end

  subgraph application["Application/ — the use cases"]
    handler["Handler"]
  end

  subgraph domain["Domain/ — the model"]
    root["Aggregate root"]
  end

  subgraph infrastructure["Infrastructure/ — the technology"]
    repository["Repository"]
  end

  database[("Database")]

  browser --> route --> controller
  controller --> handler
  handler --> root
  handler --> repository
  repository --> database
  controller --> view
  view --> browser
```

Each arrow is one part calling the next. A request for a change travels inward: the route picks a controller action, the controller validates the input and calls a handler, the handler asks a domain object to change and hands it to a repository, and the repository writes it. The answer travels back out through a view or a resource.

The same module, as folders:

```tree
modules/Orders/
  Domain/                  ← the model: entities, value objects and domain events
  Application/             ← the use cases: actions and queries with their handlers
  Infrastructure/          ← how the model is stored: table declarations and repositories
  Interface/
    Routes/                ← which address reaches which controller action
    Controllers/           ← the controllers
    Requests/              ← check what a request sends
    Resources/             ← shape the JSON a Vue page shows
    Views/                 ← pages rendered on the server
  resources/               ← Vue pages, which run in the browser
```

The full tree, with every folder a module can hold, is on [Module structure](./module-structure.md#a-modules-tree).

---

## MVC in Voltis

| | What it is in Voltis | Where it lives |
|---|---|---|
| **Model** | A layer, not a class: the entities, aggregate roots and value objects that hold the business rules, with the table declarations that describe the database and the repositories between the two. | `Domain/`, `Infrastructure/Persistence/` |
| **View** | What the visitor sees, in one of two forms: a page a view class renders on the server, or a Vue page in the browser showing JSON a resource shaped. | `Interface/Views/`, or `Interface/Resources/` with `resources/pages/` |
| **Controller** | A class whose actions each take a request, call the model, and return a response. Routes decide which action a request reaches, and a request class validates what it sent. | `Interface/Controllers/`, `Interface/Routes/`, `Interface/Requests/` |

### The model is a layer, not a class

In many MVC frameworks a model is one class per table, and that class does everything: it holds a row's data, carries the business rules, runs the queries and saves itself. This is the active-record pattern, as in Laravel's Eloquent or Rails' Active Record. It is quick to start with, and it puts the rules, the SQL and the table's shape in one class, so a change to one of them affects the others.

Voltis gives each of that class's jobs a place of its own:

| An active-record model's job | In Voltis | Where |
|---|---|---|
| Holding the business rules and behaviour | An entity, an aggregate root or a value object | `Domain/` |
| Describing the table | A `table()` declaration | `Infrastructure/Persistence/Schema/` |
| Finding and saving | A repository, with the commit methods writing what was staged | `Infrastructure/Persistence/` |
| Being the shape a screen reads | A DTO, filled by a read model | `Application/DTOs/` |

So **nothing in a Voltis app is named `Model`**, and a row is never a hand-written class: its type comes from its table's declaration. "The model" means the domain model as a whole, the classes under `Domain/`.

A module with few rules has no domain classes at all. Its model is its tables: a table repository hands out the rows themselves, and the rules are the request's validation and the table's constraints. That is tier 1, the default ([below](#you-may-not-need-the-domain-layer)).

### The view has two forms

Voltis builds a front end as a Vue single-page application by default, and renders HTML on the server with views. Both are the V of MVC, and one app can use both.

- **A server-rendered view** is a class in `Interface/Views/` whose `render()` returns an `html` template. A controller answers with it, and the page arrives as finished HTML. There are no template files: a view is TypeScript, and every value it writes is escaped for the place it sits in ([Views](../views/index.md)).
- **A Vue page** is a component in the module's `resources/pages/` folder, which runs in the browser. The controller's part is then the data: it answers with JSON, shaped by a resource in `Interface/Resources/`, and the page shows it ([The front end](../frontend/index.md)).

```typescript
// Illustrative — the two ways a controller action answers
return context.response.view(OrderView, { order });                    // HTML, rendered on the server
return context.response.json({ data: OrderResource.make(order) });     // JSON, for a Vue page to show
```

In both forms the view only shows. A view class loads nothing and decides no business rule: its data arrives ready, as props ([Keeping views simple](../views/keeping-views-simple.md)). A resource names exactly the fields a response carries, so a column added to a table never reaches a browser by accident ([Resources](../core-concepts/http/resources.md)). Which form suits which page is on [Choosing an approach](../frontend/choosing-an-approach.md).

### The controller is the standard one

A controller is what it is in any MVC framework: a class whose actions each take the request and return a response ([Controllers](../core-concepts/controllers.md)). What the structure adds is a rule about how little it does. A controller action:

- validates what the request sent, through a request class ([Form requests](../validation/form-requests.md));
- calls the code that does the work: a handler, or on tier 1 a table repository;
- shapes the answer, through a resource or a view.

It holds no business rule and, on tier 2, no SQL. The rules are further in, so they are the same rules whichever way the work is reached.

**A controller is one of several ways in.** A console command, in `Interface/Commands/`, is another: it reads the command line where a controller reads a request, and calls the same handlers. A job and a listener reach the same application code too, from the queue and from an event. Because the rules are not in the controller, none of these has to repeat them.

---

## What domain-driven design is

Domain-driven design is a way of building software around the business it serves, which it calls the **domain**: orders and stock for a shop, appointments for a clinic. The name comes from Eric Evans's 2003 book *Domain-Driven Design*. Its main ideas:

- **Model the business in code, in its own words.** The classes, methods and errors use the terms the people in the business use: an order is *placed* and *cancelled*, so the code says `Order.place()` and `order.cancel()`, not `setStatus(2)`. DDD calls this shared vocabulary the *ubiquitous language*. The names in the code and the words in a conversation about the product are the same words.
- **Keep the rules with the data they guard.** An order that must never be empty checks that itself, in the one place an order is made, so no caller can skip the check:

  ```typescript
  // Illustrative — from Order, in modules/Orders/Domain/Entities/Order.ts
  public static place(customerId: number, lines: readonly OrderLine[]): Order
  {
      if (lines.length === 0)
      {
          throw new EmptyOrderException();
      }

      const order = new Order(Identity.uuid(), customerId, 'placed', [...lines]);
      order.addDomainEvent(new OrderPlaced(order.getId(), customerId));

      return order;
  }
  ```

- **Keep the model free of technology.** The classes that hold the rules import nothing that does IO: no SQL, no HTTP, no queue. They are plain TypeScript, so the rules read as rules, and a test of them needs no database and no server.
- **Draw boundaries.** A large system is split into parts, each with its own model and its own vocabulary, and the parts are connected in a small number of deliberate ways. DDD calls each part a *bounded context*. In Voltis that part is a module ([below](#a-module-is-roughly-a-bounded-context)).

### What it gives, and what it costs

What a domain model gives:

- **A rule is written once.** `Order` refuses an empty order whether the order comes from a controller, a console command or a job.
- **The rules can be tested alone.** A unit test builds an `Order`, calls its methods and reads what it recorded, with nothing booted. A handler can be tested over in-memory implementations of its contracts, with no database ([The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler)).
- **A change of technology stays in `Infrastructure/`.** A new column, another queue driver or a different mail provider changes that layer, and the rules stay as they are.
- **A large app stays readable.** Each module holds one part of the business, in that part's words, and what it shows other modules is small.

What it costs:

- **More classes.** An entity, its value objects, a repository that maps rows to them, a contract and its binding, a handler for each change, and a read model for the screens.
- **Mapping.** A row becomes an object when it is loaded and a row again when it is written, and that code is yours to write.
- **Indirection.** A handler depends on a contract, not on the class that implements it, so there is one more step to follow when reading the code.

For data that is only stored and shown, the cost brings no benefit. That is why the domain layer is a choice a module makes for each table, not something every module must have.

---

## The building blocks

Each term below comes from domain-driven design. *What it means* gives the idea, and *In Voltis* says what it is in an app and where it lives.

| Concept | What it means | In Voltis | Read more |
|---|---|---|---|
| **Domain** | The area of the business the software serves. | What your modules are about. | |
| **Ubiquitous language** | One vocabulary shared by the people in the business and the code. | Class, method and exception names in the business's words: `Order.place()`, `EmptyOrderException`. | |
| **Bounded context** | A part of the system with its own model, in which each word has one meaning. | A module, roughly. | [Below](#a-module-is-roughly-a-bounded-context) |
| **Layers** | The rules at the centre, the technology at the edge, and dependencies pointing inward. | A module's `Domain/`, `Application/`, `Infrastructure/` and `Interface/` folders. | [Module structure](./module-structure.md#which-layer-may-import-which) |
| **Entity** | An object known by its id: two orders with the same lines are still two orders. | A class extending the shared `Entity`, in `Domain/Entities/`. | [Entities](../core-concepts/domain-model.md#entities) |
| **Value object** | An immutable value with no id, equal to another whenever their values are: a SKU, an amount of money. It validates itself when it is made. | A class extending the shared `ValueObject`, in `Domain/ValueObjects/`. | [Value objects](../core-concepts/domain-model.md#value-objects) |
| **Aggregate** | A cluster of objects that change together under one set of rules: an order and its lines. | The root, and the entities it owns, in one module's `Domain/Entities/`. | [Aggregate roots](../core-concepts/domain-model.md#aggregate-roots) |
| **Aggregate root** | The one object of an aggregate that outside code holds. Every change goes through it, so its rules always hold. | A class extending the shared `AggregateRoot`. | [Aggregate roots](../core-concepts/domain-model.md#aggregate-roots) |
| **Factory** | The one place an object is made, so a new one is always valid. | Static methods on the class: `create()` or a domain verb for a new object, `reconstitute()` for a stored one. | [Entities](../core-concepts/domain-model.md#entities) |
| **Domain event** | A record that something happened in the business, named in the past tense: `OrderPlaced`. | A class in `Domain/Events/`, recorded by an aggregate root and released once its commit has stood. | [Domain events](../events/domain-events.md) |
| **Domain service** | A business rule that spans several domain objects and belongs on none of them. | A plain class in `Domain/Services/`, named by its role: `CalendarEventConflictChecker`. | [The kinds of service](./module-structure.md#the-kinds-of-service) |
| **Domain exception** | A business rule that was broken, said in business terms, with no HTTP status. | A class extending `DomainException`, in `Domain/Exceptions/`. | [Domain exceptions](../core-concepts/domain-exceptions.md) |
| **Repository** | Finds and stores aggregates, so the model never sees SQL. | An aggregate repository in `Infrastructure/Persistence/`, reached through its contract. | [Aggregate repositories](../database/orm/aggregate-repositories.md) |
| **Use case** (application service) | One thing the app does: it loads what it needs, asks the model to change, and saves. It holds the steps, not the rules. | An action or a query with its handler, or an application service, under `Application/`. | [The application layer](../core-concepts/application-layer.md) |
| **Contract** | What a use case needs from the outside, stated as an interface it owns. | An interface in `Application/Contracts/`, implemented in `Infrastructure/` and bound by the module's service provider. | [Contracts](./module-structure.md#contracts-belong-to-the-application-layer) |
| **Read model** | A read built for a screen, apart from the objects that are loaded to be changed. | A read-model class in `Infrastructure/Persistence/`, behind a contract, returning DTOs. | [Handlers](../core-concepts/application-layer.md#handlers) |
| **Unit of work** | The set of changes one request makes, written together. | `stage()` on a repository, then `this.commit()`. | [The commit methods](../core-concepts/application-layer.md#the-commit-methods) |

---

## A module is, roughly, a bounded context

A bounded context is a part of the system with a model of its own, inside which every word has exactly one meaning. The word *order* shows why the boundary matters. To the people who take payment, an order is lines, prices and a total. To the people in the warehouse, the same order is parcels, weights and an address. One `Order` class that serves both grows every field and every rule of both, and a change for one team breaks the other.

DDD's answer is two models, one for each context, each small and exact. In Voltis each would be a module: `Orders` with its `Order`, and `Shipping` with its `Shipment`, joined only by the order's id.

**In Voltis a module is, roughly, a bounded context.** A module owns:

- **its domain model:** its entities, value objects, domain events and the rules they carry;
- **its tables,** declared once, in its own `Schema/` folder;
- **its vocabulary:** the names inside it mean what that part of the business means by them.

Little crosses the boundary, and each crossing is deliberate:

- **An id.** An order holds its customer's id, never the customer ([Aggregates belong to a module](./module-structure.md#aggregates-belong-to-a-module)).
- **An application service or a contract.** Orders reserves stock by calling the Catalogue module's application service, and never touches a stock item itself.
- **An application event.** A module's domain events stay inside it. What other modules may listen to is the application events it publishes ([Events between modules](./module-structure.md#events-between-modules)).

**Roughly, because Voltis does not hold the boundary strictly**, and a small app does not need it to:

- **A module can be a plain feature.** A tier-1 module that reads and writes a few tables has no model to protect. It is a folder that keeps one feature's code together, and that is a good enough reason for it to exist.
- **Tables are shared where that is the honest shape.** A module may import another module's table declaration, for a foreign key or a read, and a table no single module owns lives in `shared/`.
- **Nothing checks the boundary.** An import that crosses it compiles and runs. It is a convention held in review, like the rules between the layers.

Hold the boundary more strictly as a module gains rules. The more rules a module's data carries, the more the boundary protects: other modules go through its services and events, and refer to its aggregates by id.

---

## The layers of a module

Inside a module the code is kept in layer folders, and dependencies point inward, toward the domain. Beside them, `resources/` holds the code that runs in the browser.

| Layer | Holds | Its part in MVC | Its part in DDD |
|---|---|---|---|
| `Domain/` | Entities, aggregate roots, value objects, domain events, domain exceptions and domain services. | The model. | The domain model: the rules, with no IO. |
| `Application/` | Actions and queries with their handlers, application services, contracts, DTOs, jobs, listeners and mail classes. | The work a controller asks for. | The use cases, which hold the steps and no rules. |
| `Infrastructure/` | Table declarations, repositories, read models, adapters for other systems, and the service provider. | How the model is stored. | The technology, behind the application layer's contracts. |
| `Interface/` | Controllers, routes, requests, resources, views, console commands, middleware and session schemas. | The controller and the view. | The ways in and out. |
| `resources/` | Vue pages and components, built by Vite. | The view, in the browser. | Outside the layers: it reaches the server only through its JSON routes. |

What each folder inside a layer holds, and which layer may import which, are on [Module structure](./module-structure.md). The app around the modules, `shared/` among it, is on [Project structure](../getting-started/project-structure.md).

---

## One request through both

A visitor places an order. The Orders module has a domain model, so the request crosses every layer.

**The controller** validates the input and calls the handler. It holds no rule about orders:

```typescript
// Illustrative — OrderController.store, in modules/Orders/Interface/Controllers/OrderController.ts
public async store(context: Context): Promise<HttpResponse>
{
    const input = await context.request.validate(PlaceOrderRequest);
    const orderId = await this.placeOrder.handle(new PlaceOrderAction(input.customerId, input.lines));

    return context.response.json({ data: { id: orderId } }, HttpStatus.CREATED);
}
```

**The handler** carries out the use case. It builds the domain objects, hands the order to its repository, and commits:

```typescript
// Illustrative — PlaceOrderHandler.handle, in modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
public async handle(action: PlaceOrderAction): Promise<string>
{
    const lines = action.lines.map((line) => OrderLine.create(Sku.create(line.sku), line.quantity, Money.create(line.unitPrice)));
    const order = Order.place(action.customerId, lines);

    this.orders.stage(order);   // no SQL yet
    await this.commit();        // writes the order and its lines

    return order.getId();
}
```

**The domain objects** check the rules as they are made. `Sku.create()` refuses a value that is not a SKU, `OrderLine.create()` refuses a quantity below one, and `Order.place()` refuses an order with no lines and records that an order was placed.

**The repository** is the handler's `this.orders`. The handler knows it only as a contract, `OrderRepositoryInterface`, from its own layer. The class that implements it, in `Infrastructure/`, maps the order and its lines to rows. `this.commit()` then writes everything that was staged, in one transaction, and once the writes stand it releases the order's `OrderPlaced` event to its listeners.

**When a rule is broken**, the domain throws its own exception, such as `EmptyOrderException`, which knows nothing of HTTP. An exception handler in the `Interface/` layer decides what status and body that becomes ([Domain exceptions](../core-concepts/domain-exceptions.md)).

**A read takes a shorter path.** Showing a customer's orders changes nothing, so it does not load whole aggregates. The controller calls a query's handler, the handler asks a read model for DTOs, and a resource or a view shows them:

```typescript
// Illustrative — GetCustomerOrdersHandler.handle, in modules/Orders/Application/Queries/GetCustomerOrders/
public async handle(query: GetCustomerOrdersQuery): Promise<readonly OrderSummaryDTO[]>
{
    return await this.orderSummaries.forCustomer(query.customerId);
}
```

Writes go through the model, so its rules hold. Reads go around it, so a screen can ask for exactly the shape it shows.

---

## You may not need the domain layer

Voltis offers two ways to persist a table, called tiers, and a module picks one for each table.

**Tier 1 is the default, and it is plain MVC.** A table repository hands out the table's rows themselves, and a controller reads and changes them directly:

```mermaid
flowchart LR
  browser(["Browser"]) --> route["Route"] --> controller["Controller"]
  controller --> repository["Table repository"] --> database[("Database")]
  controller --> view["View or resource"] --> browser
```

There is no `Domain/` folder, no handler, no contract and no mapping. The rules are the request's validation and the table's constraints. Most create, read, update and delete work is this shape, and it is a first-class way to build, not a stage every module is expected to leave.

**Tier 2 adds the domain model.** An aggregate repository maps rows to aggregate roots, and the code changes a root through its own methods, as in the order above.

| Stay on tier 1 when | Move to tier 2 when |
|---|---|
| The row is what the code works with: a screen reads and edits the table's columns. | The data has rules that must hold wherever it changes. |
| The rules are the input's validation and the table's unique keys. | Several rows must agree with each other: an order and its lines. |
| A change is "set these columns". | A change has a name in the business: *place*, *cancel*, *approve*. |
| One place in the app writes the table. | Several places change the data: a controller, a job, a console command. |

- **Choose for each table, not for the whole app.** One module can hold a tier-1 table and a tier-2 aggregate. The tiers share one unit of work, so one `this.commit()` writes both when their tables are on the same connection.
- **Start on tier 1 and promote later.** The table, its declaration and the routes stay as they are. [Building a module](../database/orm/building-a-module.md) builds a module on tier 1 and then promotes it to tier 2, one step at a time. It is the best page to read next if you learn by building.

How the tiers compare in full is on the [ORM](../database/orm/index.md#how-to-choose) overview.

---

## Where does this code go?

| What you are writing | Where it goes |
|---|---|
| A rule about one object that must always hold | The entity or value object itself, in `Domain/`, checked in its factory or its method |
| A rule across the objects of one aggregate, such as an order and its lines | The aggregate root |
| A business rule over several domain objects that belongs on none of them | A domain service, in `Domain/Services/` |
| A business rule that was broken | A domain exception, in `Domain/Exceptions/` |
| A change the app makes, as steps: load, ask the model, save | An action and its handler, in `Application/Actions/<Name>/` |
| A read for a screen | A query and its handler, in `Application/Queries/<Name>/`, over a read model that returns DTOs |
| Steps several handlers share | An application service, in `Application/Services/` |
| What a use case needs from outside: a repository, a read model, another system | A contract, in `Application/Contracts/` |
| A table's declaration | `Infrastructure/Persistence/Schema/` |
| SQL and the query builder | `Infrastructure/Persistence/`, or on tier 1 a controller, a route or a console command |
| A call to another system: a payment provider, a calendar | An adapter in `Infrastructure/Services/`, behind a contract |
| Checking the shape of what a request sent | A request class, in `Interface/Requests/` |
| Turning a domain exception into a status and a body | An exception handler, in `Interface/` |
| Choosing which fields a response carries | A resource, in `Interface/Resources/` |
| A page's HTML | A view, in `Interface/Views/`, or a Vue page, in `resources/pages/` |
| A reaction to something that happened | A listener, in `Application/Listeners/` |
| Work that runs later, on the queue | A job, in `Application/Jobs/` |

**Input validation and a business rule are easy to confuse.** *Input validation* asks whether the request is well formed: the field is present, it is a number, it is an email address. It belongs to the request class, in `Interface/`. A *business rule* asks whether the change is allowed: this order can still be cancelled, this slot is not already booked. It belongs to the domain, and it holds whatever sent the request.

The words Voltis keeps apart are on Module structure: [the kinds of service](./module-structure.md#the-kinds-of-service), [two meanings of "interface"](./module-structure.md#two-meanings-of-interface), and [actions and console commands](./module-structure.md#actions-and-console-commands).

---

## Where the rest of the framework sits

| Feature | Layer | Why there |
|---|---|---|
| Console commands | `Interface/Commands/` | The command line is a way in, like HTTP. A command calls the same handlers a controller does ([Commands](../console/commands.md)). |
| Middleware | `Interface/Middleware/` | It works on the request and the response. |
| Session schemas | `Interface/Session/` | A session belongs to a request, so only the interface layer reads it ([Session schemas](../session/schemas.md)). |
| The signed-in user | `Interface/` | `context.user` is read from the request, in a controller or a middleware, which hands a handler what it needs of the user, such as the id ([Authentication](../auth/index.md)). |
| The users table | A module of the app's own, `modules/Users/` in a new app | The users table is the app's, declared in that module's `Schema/` like any other table ([The starter kit](../auth/starter-kit.md)). |
| Jobs | `Application/Jobs/` | A job is application work that runs later. It is not a way in ([Jobs](../queue/jobs.md)). |
| Listeners and subscribers | `Application/Listeners/` | A reaction to an event is application work too ([Events](../events/index.md)). |
| Mail classes and mail views | `Application/Mail/` | Handlers, listeners and jobs send mail, and none of them may import `Interface/` ([Mail classes](../mail/mail-classes.md)). |
| Custom validation rules | `Infrastructure/Validation/Rules/` | A rule often depends on a service of this layer, such as an address lookup or a third-party API ([Custom rules](../validation/custom-rules.md)). |
| Facades | `Interface/Facades/` | A convenience for route closures and glue code. The inner layers keep constructor injection ([Facades and helpers](../core-concepts/facades-and-helpers.md)). |

---

## What Voltis leaves out

Voltis uses the parts of domain-driven design that are worth their cost in an ordinary web application, and leaves out heavier patterns that are often used with it:

- **No command bus.** A controller injects a handler and calls its `handle()`, an ordinary method call the compiler checks.
- **No event sourcing.** An aggregate is stored as rows holding its current state, not as the list of events that led to it. Domain events announce a change; they are not the record of it.
- **No second store built for reads.** Some domain-driven systems keep a second set of tables, shaped for each screen and filled from events. In Voltis a read is a read model's query over the app's own tables. This is about how reads are modelled, not about database servers: Voltis does support read replicas, and a read model's query can run on one ([Read/write splitting](../database/read-write-splitting.md)).
- **No required domain layer.** Tier 1 has none, and both tiers are first-class.

---

## Common questions

**Where did my model class go?** It was split by job: the rules into `Domain/`, the table's shape into a `table()` declaration, and finding and saving into a repository ([above](#the-model-is-a-layer-not-a-class)). On tier 1 the rows a table repository hands out are the closest thing to an active-record model: typed objects you change by assigning to them, then stage and commit.

**Do I have to use domain-driven design to use Voltis?** No. A tier-1 module is a table, a repository, a controller and its routes. The layer folders are there when a module needs them.

**Is every module a bounded context?** Roughly. A module with a domain model should be treated as one. A small tier-1 module is a feature folder, and that is fine ([above](#a-module-is-roughly-a-bounded-context)).

**Can a controller use the database directly?** On tier 1, yes: it injects a table repository, or uses the query builder. On tier 2 the writes go through a handler and the model, so the rules hold.

**Does the framework enforce the layers?** No. The rules about which layer may import which are conventions: an import that breaks one compiles and runs. Hold them in review ([Module structure](./module-structure.md#which-layer-may-import-which)).

**How do two modules work together?** Through ids, a module's application services or contracts, and the application events it publishes. Never by reaching into another module's `Domain/` or `Infrastructure/`.

**Where do I start?** Build a tier-1 module, then promote it: [Building a module](../database/orm/building-a-module.md) walks both.

---

## Related

- [Project structure](../getting-started/project-structure.md) — the app around the modules: the top level, `modules/`, `shared/` and what a new app starts with.
- [Module structure](./module-structure.md) — the reference for a module's layers: every folder, which layer may import which, and where contracts live and are bound.
- [Building a module](../database/orm/building-a-module.md) — the guided build: a module on tier 1, then promoted to tier 2.
- [The domain model](../core-concepts/domain-model.md) — the classes the `Domain/` layer is written with: entities, aggregate roots, value objects and domain events.
- [The application layer](../core-concepts/application-layer.md) — handlers, application services and the commit methods.
- [ORM](../database/orm/index.md) — table repositories and aggregate repositories, and how to choose between them.
- [Controllers](../core-concepts/controllers.md) — the C: actions, injection and responses.
- [Views](../views/index.md) — the V, rendered on the server.
- [The front end](../frontend/index.md) — the V, in the browser: Vue pages and the JSON routes they call.

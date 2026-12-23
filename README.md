<p align="center">
  <img src=".github/assets/voltis-framework-logo-v2.png" alt="Voltis Framework" width="880"/>
</p>

<br/>

## What is Voltis?

Voltis is a framework based on TypeScript and powered by Bun.js - It runs on a modular architecture so each feature is focused and separated from one another. The framework still brings everything together to create an expressive and elegant public facing structure and API.

The key focus for Voltis is speed and features. Voltis is designed to be fast, flexible and very opinionated - Voltis has been designed so that you just follow the conventions and not have to worry about structure or best practices because, Voltis has already solved this for you.

Voltis is a full-stack web framework for the TypeScript world and designed to be used to write small web apps, all the way to high traffic web apps or servers.

## Core values

- Structure and architectural consistency are critical. Every app is a set of modules built on MVC and domain-driven design: MVC gives a request its path, from route to controller to view, and domain-driven design keeps the business rules in plain classes, apart from the database and HTTP.
- Explicit over magic: no decorators and no reflection metadata. The container reads your constructors' types, so the code you read is the code that runs.
- Voltis has taken a lot of inspiration from PHP frameworks and their expressive nature, so a lot of similarities follow in this framework.
- Voltis has a focus on being very async based, making the most of server resources and having a huge interest in threading, asynchronous design and event driven development.
- Security comes first: defaults lean to the safe choice, and a missing config file or a malformed setting stops the app at boot rather than failing quietly later.

## What does the name Voltis mean?

Voltis is a combination of two words. The first one being "Voltage", this links to electricity and resembles the framework's focus on performance, being reactive, modern and powerful. And the second word is "Artis", a Latin word meaning "Craft". The second word links to the idea of "crafting" something with Voltis.

## Quick start and feature highlights

### Quick start

With Bun 1.5.0 or a later 1.5 release, on Ubuntu Linux or macOS:

```bash
bun create voltis my-app
cd my-app
bun run dev
```

`bun create voltis` copies the starter, writes `.env`, installs the dependencies and sets the app's key. `bun run dev` starts the app's server, and Vite's development server beside it for the front end, at `http://127.0.0.1:3000/`. [Installation](https://voltis.io/docs/getting-started/installation) covers the command and its options, and the [quick start](https://voltis.io/docs/getting-started/quick-start) takes it from there.

### Feature highlights

A new app has both sides from its first run: a Voltis server, and a Vue 3 single-page application in front of it, in one repository and one language.

**The back end**

- **Modules, with no wiring.** Each feature is a module the app finds as it starts, and the container builds every class from its constructor's types, with no decorators.
- **PostgreSQL, typed end to end.** Tables declared once in TypeScript, a typed query builder, repositories with a unit of work, and transactions.
- **More than requests.** Events, background jobs with workers, retries and a schedule, mail, sessions, and sign-in with passwords, magic links and email verification.
- **Safe from the start.** A new app has encrypted cookies, CSRF protection, security headers and a content security policy, a validated environment, and logs that hide secrets.

**The front end**

- **Vue 3 in TypeScript, built with Vite.** Pages live in the module they belong to, beside the server code that feeds them.
- **A typed client.** `voltis/client` sends the session's cookie and the CSRF token itself, calls only the app's own address, and hands a failed validation back as each field's messages.
- **Server-rendered views too.** HTML written as TypeScript templates, every value escaped for where it sits, for a page that needs no script. An app can mix the two.
- **Sign-in already built.** The pages for signing up, verifying an email address, signing in and resetting a password are your app's own Vue code, to keep or change.

**Why they work well together**

- **Types cross the boundary.** What a route answers with and what a form sends are plain type files both sides import, so a change on one side fails to compile on the other.
- **A page's address is written once.** The server's routes and the Vue router read it from the same file.
- **Server code cannot reach the browser.** The build fails when a page imports server code, such as the app's config.
- **One command each way.** `bun run dev` runs both sides, restarting the server and reloading the page as you work, and `bun run build` builds both for production.

**For AI coding agents**

- **Guidance that ships with the framework.** A new app's `AGENTS.md` and `CLAUDE.md` point an agent to rule files and the docs in `node_modules/voltis`, updated with each release, so an agent that has never seen Voltis builds the app the way Voltis means it to be built ([Building with AI agents](https://voltis.io/docs/getting-started/ai-agents)).

The snippets below follow one feature, placing an order, through an app. Imports are left out, and each snippet's first line names its file.

**A module** holds one feature, with MVC at its edge and domain-driven design inside:

```tree
modules/Orders/
  OrdersModule.ts                ← found at boot; wires the module's routes, events and schedule
  Domain/                        ← the business rules: Order, OrderPlaced
  Application/                   ← the use cases: handlers, listeners, jobs
  Infrastructure/                ← tables, repositories and read models
  Interface/                     ← routes, controllers, requests, views and commands
  resources/                     ← the module's Vue pages
```

**Routes and sign-in.** `HttpGroup.Auth` refuses a visitor who is not signed in. A new app already has sign-in: its `Users` module has pages for signing up, verifying an email address, signing in and out, and resetting a password.

```ts
// modules/Orders/Interface/Routes/orders.routes.ts
export function registerOrdersRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post('/action/orders', OrderController.store).name('orders.store');
        group.get('/orders/:id', OrderController.show).name('orders.show');
    });
}
```

**Validation.** A request class declares its schema, and the input it hands back is typed from it:

```ts
// modules/Orders/Interface/Requests/PlaceOrderRequest.ts
export class PlaceOrderRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            lines: v.array({
                sku: v.string().required().max(32),
                quantity: v.number().integer().min(1).required(),
            }).required().min(1),
        });
    }
}
```

**A controller** validates the input and hands the work to the application layer. The container builds it with its handler, read from the constructor's type:

```ts
// modules/Orders/Interface/Controllers/OrderController.ts
export class OrderControllerDefinition extends Controller
{
    public constructor(private readonly placeOrder: PlaceOrderHandler)
    {
        super();
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(PlaceOrderRequest);
        const customer = context.auth.userOrFail();
        const orderId = await this.placeOrder.handle(new PlaceOrderAction(customer.id, input.lines));

        return context.response.json({ id: orderId }, HttpStatus.CREATED);
    }
}

export const OrderController = bindController(OrderControllerDefinition);
```

**The domain.** The order's rules, and the event it raises, live in a plain class:

```ts
// modules/Orders/Domain/Entities/Order.ts
export class Order extends AggregateRoot<string>
{
    public static place(customerId: number, lines: readonly OrderLine[]): Order
    {
        if (lines.length === 0)
        {
            throw new EmptyOrderException();
        }

        const order = new Order(Identity.uuid(), customerId, [...lines]);
        order.addDomainEvent(new OrderPlaced(order.getId(), customerId));

        return order;
    }

    // …its private constructor, and the order's other rules
}
```

**The application layer.** A handler stages the order through its repository's contract, and commits the unit of work. The repository, in `Infrastructure/`, maps the order to its rows and back:

```ts
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
export class PlaceOrderHandler extends Handler
{
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        const order = Order.place(action.customerId, action.lines);

        this.orders.stage(order);   // no SQL yet
        await this.commit();        // writes the order, then hands OrderPlaced to its listeners

        return order.getId();
    }
}
```

**The database.** A table is declared once, in TypeScript, and read through a typed query builder:

```ts
// modules/Orders/Infrastructure/Persistence/Schema/OrdersTable.ts
export const orders = table('orders', {
    id: uuid().primaryKey(),
    customerId: foreignId(() => users.id),
    status: text().oneOf(['placed', 'paid', 'cancelled']),
    ...timestamps(),
}, { timestamps: true });

// modules/Orders/Infrastructure/Persistence/OrderSummaryReadModel.ts
const rows = await db().from(orders)
    .select(orders.id, orders.status, orders.createdAt)
    .where(orders.customerId.eq(customerId))
    .orderBy(orders.createdAt.desc())
    .limit(20)
    .get();
// → readonly { id: string; status: 'placed' | 'paid' | 'cancelled'; createdAt: Instant }[]
```

**Events and jobs.** The module wires its listeners and its schedule. On the `database` queue connection, a job runs on a queue worker and is tried again when it fails; a new app starts on the `sync` connection, which runs each job once, inside the call that queues it:

```ts
// modules/Orders/OrdersModule.ts
public override events(events: EventRegistrar): void
{
    events.listen(OrderPlaced, ReserveStock);
}

public override schedule(schedule: Schedule): void
{
    schedule.job(ExpireUnpaidOrdersJob).everyFifteenMinutes();
}

// modules/Orders/Application/Listeners/ReserveStock.ts
export class ReserveStock extends Listener
{
    public async handle(event: OrderPlaced): Promise<void>
    {
        await this.queue(ReserveStockJob, { orderId: event.orderId });
    }
}

// modules/Orders/Application/Jobs/ReserveStockJob.ts
export class ReserveStockJob extends Job<{ orderId: string }>
{
    public static override maxAttempts = 5;

    public constructor(private readonly warehouse: WarehouseInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.warehouse.reserveStockFor(this.payload.orderId, this.context.signal);
    }
}
```

**Views and the front end.** A page is rendered on the server, with every value escaped for where it sits:

```ts
// modules/Orders/Interface/Views/OrderView.ts
export class OrderView extends View<{ order: OrderSummaryDTO }>
{
    public render(): Template
    {
        return html`
            <h1>Order ${ this.props.order.id }</h1>
            <p>${ this.props.order.status }, placed ${ this.props.order.placedAt }</p>
        `;
    }
}

// in a controller
return context.response.view(OrderView, { order });
```

Or it is a Vue page, whose client sends the session's cookie and the CSRF token itself, and hands back a failed validation as each field's messages:

```ts
// modules/Orders/resources/pages/PlaceOrder.vue, in its <script setup lang="ts">
const fieldErrors = ref<FieldErrors<PlaceOrderInput>>({});
const placedOrderId = ref<string | null>(null);

async function placeOrder(input: PlaceOrderInput): Promise<void>
{
    const response = await client.post<PlacedOrderJson, PlaceOrderInput>('/action/orders', input);

    if (response.ok)
    {
        placedOrderId.value = response.data.id;
    }
    else
    {
        fieldErrors.value = response.error.fields;
    }
}
```

**Commands.** A command is found where it lives, with no registration, and runs with `bun voltis orders:expire-unpaid`:

```ts
// modules/Orders/Interface/Commands/ExpireUnpaidOrdersCommand.ts
export class ExpireUnpaidOrdersCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('orders:expire-unpaid');

    public static readonly description = 'Cancel the orders left unpaid for a day.';

    public constructor(private readonly expireUnpaid: ExpireUnpaidOrdersHandler)
    {
        super();
    }

    public async handle(): Promise<number>
    {
        const cancelled = await this.expireUnpaid.handle();

        return this.succeed(`${cancelled} unpaid orders cancelled.`);
    }
}
```

## Documentation

The documentation is at **[voltis.io/docs](https://voltis.io/docs/)**, with search and a menu of versions. The links below open the docs for the latest release. The docs for `master`, with what is not released yet, are at [voltis.io/docs/master](https://voltis.io/docs/master/).

It is written as the framework is built, in this repository, in [`packages/voltis-framework/docs/`](./packages/voltis-framework/docs/).

### Getting started

- [Installation](https://voltis.io/docs/getting-started/installation) — making an app with `bun create voltis`, the editor, and versions.
- [Quick start](https://voltis.io/docs/getting-started/quick-start) — from a new app's first run to a Vue page of your own.
- [Running your app](https://voltis.io/docs/getting-started/running-your-app) — developing with `bun run dev`, building for production, and type-checking.
- [Project structure](https://voltis.io/docs/getting-started/project-structure) — where everything in an app lives, and what a new app starts with.
- [Building with AI agents](https://voltis.io/docs/getting-started/ai-agents) — the guidance an AI coding agent reads in a new app.

### Architecture

- [Overview](https://voltis.io/docs/architecture/overview) — how a Voltis app is laid out, from Bun to your modules, and the order it boots in.
- [Framework conventions](https://voltis.io/docs/architecture/conventions) — the files, exports, names and imports a Voltis app follows.
- [Domain-driven design and MVC](https://voltis.io/docs/architecture/ddd-and-mvc) — the two ideas an app's structure is built on, and where each kind of code goes.
- [Module structure](https://voltis.io/docs/architecture/module-structure) — a module's layers, and which layer may import which.
- [Request lifecycle](https://voltis.io/docs/architecture/request-lifecycle) — the path one request takes through the framework.
- [Dependency injection](https://voltis.io/docs/architecture/dependency-injection) — how the container builds your classes from their types, with no decorators.

### Building an app

- [Core concepts](https://voltis.io/docs/#core-concepts) — routing, middleware, controllers, requests and responses, the domain model, the application layer and the service container.
- [The front end](https://voltis.io/docs/frontend/) — a Vue 3 single-page application in TypeScript, built with Vite.
- [Views](https://voltis.io/docs/views/) — HTML rendered on the server: templates, layouts, components and forms.
- [Validation](https://voltis.io/docs/validation/) — schemas, form requests and rules.
- [Configuration](https://voltis.io/docs/config/) — config files and the validated environment.
- [Console](https://voltis.io/docs/console/) — commands, generators and `voltis dev`.
- [Date and time](https://voltis.io/docs/datetime/) — dates, times, durations and time zones.
- [Pagination](https://voltis.io/docs/pagination/) — splitting a JSON response's rows into pages.
- [Utilities](https://voltis.io/docs/#utilities) — small value types for app code, such as `Result` and `ByteSize`.
- [Testing your app](https://voltis.io/docs/testing/) — what an app can test today with Bun's test runner; Voltis's own testing tools for apps are planned for after the MVP.

### Data and background work

- [Database](https://voltis.io/docs/database/) — PostgreSQL: running SQL, table declarations, the query builder and the ORM, and basic migrations for your own tables.
- [Events](https://voltis.io/docs/events/) — application, domain and framework events, and the listeners that react to them.
- [Jobs and queues](https://voltis.io/docs/queue/) — background jobs, workers, retries and scheduling.
- [Mail](https://voltis.io/docs/mail/) — mail classes and views, queued mail and SMTP.

### Users and security

- [Sessions](https://voltis.io/docs/session/) — the session, flash data and CSRF protection.
- [Authentication](https://voltis.io/docs/auth/) — users, signing in, passwords, magic links and email verification.
- [Staying secure](https://voltis.io/docs/security/staying-secure) — keeping an app secure, with links to each section's security pages.
- [Hashing](https://voltis.io/docs/hashing/) — password hashing and general-purpose hashes.
- [Encryption](https://voltis.io/docs/encryption/) — encryption, signing and key rotation.

### Running in production

- [Deployment](https://voltis.io/docs/#deployment) — production builds, HTTPS and TLS, and config and environment variables in production.
- [Logging](https://voltis.io/docs/logging/) — channels, transports, request logging and hiding secrets.
- [System](https://voltis.io/docs/#system) — how an app boots, its kernels, graceful shutdown, and failures no handler caught.
- [Servers](https://voltis.io/docs/servers/http) — the HTTP server.

## Internal framework testing

This section is for working on Voltis itself. To test an app built on Voltis, see [Testing your app](https://voltis.io/docs/testing/): Voltis's testing tools for apps are planned for after the MVP.

Voltis tests itself with Bun's built-in test runner. Bun does not check types, so a passing run says nothing about them: run `bun run typecheck` as well.

### Where the tests live

| Tier | Where | What it tests |
| --- | --- | --- |
| Unit and integration | `packages/voltis-framework/src/modules/<Module>/tests/`, in `Unit/`, `Integration/`, and sub-areas such as `Http/tests/Routing/` | one module's classes, alone and working together |
| Live | `tests/Live/` in the Database, Queue, Session, Mail and Auth modules | those modules against a real PostgreSQL server |
| Feature | `packages/voltis-framework/tests/Feature/`, in files ending `.feature.test.ts` | the assembled framework from the outside: a real `Application.boot()` and real HTTP requests |

- **The live tiers** need PostgreSQL on `localhost:5432`, with the user `voltis` and a `voltis_test` database, which the [development container](./docker/README.md) provides. They run only through their own commands, never as part of `test:all`.
- **Slow cases**, those that take more than about half a second, are skipped unless `VOLTIS_TEST_SLOW=true` is set, which the `:slow` commands do.
- **The unit, integration and live tests run their files in parallel**, each in a process of its own. The feature tier runs its files one after another, since they share the same fixture apps.

### Commands

Run these from the repository root.

| Command | What it runs |
| --- | --- |
| `bun run test:changed` | only the unit and integration test files a change reaches through its imports |
| `bun run test:all` | every unit and integration test |
| `bun run test:all:slow` | the same, with the slow cases |
| `bun run test:all:serial` | the same tests in one process, one file at a time, for a failure that depends on the order of files |
| `bun run test:feature:all` | the feature tier |
| `bun run test:feature:all:slow` | the feature tier, with the slow cases |
| `bun run test:live` | every live tier, six files at a time |
| `bun run test:full` | every tier: unit and integration, then feature, each with the slow cases, then every live tier |
| `bun run typecheck` | `tsc` over the framework's source and its tests |
| `bun run lint` | `bun lint` over the repository, with the rules in `bunfig.toml` |
| `bun run test:e2e:build` | builds the example app with `--minify` and starts it as a deployment does |
| `bun run test:coverage` | every unit and integration test, with Bun's coverage report |

For one module at a time:

- `test:http`, `test:routing`, `test:middleware`, `test:config`, `test:system`, `test:container`, `test:console`, `test:logging`, `test:pagination`, `test:hashing`, `test:database`, `test:auth`, `test:domain`, `test:application`, `test:events`, `test:mail`, `test:view`, `test:client`, `test:storage`, `test:job`, `test:queue`, and `test:internal` for the shared test helpers. `test:http:only` leaves out the Http module's sub-areas, and `test:hashing:slow` adds the Hashing module's slow cases.
- A module with no script runs with `bun test --parallel src/modules/<Module>/tests`, from `packages/voltis-framework`.
- Each live tier has a command of its own: `test:database:live`, `test:queue:live`, `test:session:live`, `test:mail:live` and `test:auth:live`. Each has a `:keep` variant that leaves the test schemas in place afterwards, to inspect.

While working, run `test:changed` or the module's own script. Before calling a change done, run `test:all`, `test:feature:all` and `typecheck`, and the live tier of each module the change touched.

> Coverage note: Bun's `All files` metric includes files loaded during the test run (excluding ignored paths), not every file in the repository.
> Files with no tests that are never imported yet will not appear in the report until they are exercised.

## Contributing

Bug reports, questions and ideas are welcome as [issues](https://github.com/PointOneLabs/Voltis-Framework/issues). [CONTRIBUTING.md](./CONTRIBUTING.md) covers how the repository is laid out, the development container and the code style, for anyone sending a change.

## Security

Please report a vulnerability privately, to **security@voltis.io**, and never in a public issue. [SECURITY.md](./SECURITY.md) says what to include and which versions get fixes.

## Sponsoring

Voltis is free to use. If it helps you and you would like to support the work on it, you can [sponsor its author on GitHub](https://github.com/sponsors/embluk).

## Licence

Voltis is released under the [Apache License 2.0](./LICENSE).

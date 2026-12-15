# Project structure

A Voltis app is a folder of feature modules, a `shared/` folder of what those modules have in common, and a thin layer of bootstrap and configuration around them. Each feature — a blog, orders, a calendar — lives in one folder under `modules/`, with everything it owns inside: its domain classes, its use cases, its tables and repositories, its controllers and routes. The framework finds each module at boot, so adding a feature never means editing a central list.

This page walks the top level of an app and what a new app starts with. How one module is organised inside — its layers, and which may import which — is on [Module structure](../architecture/module-structure.md). Why an app is structured this way is on [Domain-driven design and MVC](../architecture/ddd-and-mvc.md), and [Building a module](../database/orm/building-a-module.md) builds one module step by step.

```tree
my-app/
  main.ts               ← the entry point
  bootstrap/            ← creates the app and its per-channel kernels
  config/               ← the framework's settings, one file per area
  database/
    migrations/         ← the app's migrations: plain SQL files db:migrate runs
  env.schema.ts         ← the environment variables the app reads, typed and validated
  modules/              ← one folder per feature
  shared/               ← the bases, wiring and tables the modules share
  public/               ← files served as they are, such as a favicon
  storage/              ← files the app writes at run time, such as logs
  vite.config.ts        ← the front end's build, for an app that has one
  package.json          ← the app's dependencies, and the Bun versions it supports
  tsconfig.json         ← the compiler options, and the two type-checks below, for editors
  tsconfig.server.json  ← the server's type-check
  tsconfig.resources.json ← the front end's type-check
  .env.example
  .gitignore
  README.md
  AGENTS.md             ← for AI agents: the app's own notes, and where Voltis's guidance is
  CLAUDE.md             ← Claude Code's entry: loads AGENTS.md and Voltis's guidance
```

---

## The top level

| Path | Holds |
|---|---|
| `main.ts` | The single entry for every channel: `bun main.ts` serves HTTP, and `bun main.ts <command>` runs a console command. It creates the app and hands control to it; nothing else belongs here. |
| `bootstrap/App.ts` | Creates the `App` and gives it one kernel per channel. Routes are not wired here: each module registers its own. |
| `bootstrap/HttpKernel.ts` | The HTTP channel's declarations: global middleware, the input transforms run on every request body, and the app-wide exception handler mappings ([Exception handling](../core-concepts/exception-handling.md)). |
| `bootstrap/ConsoleKernel.ts` | The console channel's declarations: commands from outside the scanned folders, console exception handlers and command aliases ([Console](../console/index.md)). |
| `bootstrap/JobKernel.ts` | The job channel's kernel: how a job's failure is answered, through its exception handler mappings ([Failures and retries](../queue/failures-and-retries.md)). |
| `config/` | The framework's settings, one file per area — `app.ts`, `auth.ts`, `cors.ts`, `database.ts`, `http.ts`, `logging.ts`, `mail.ts`, `queue.ts` and the rest — each exporting its settings ([Configuration](../config/index.md)). |
| `database/migrations/` | The app's migrations: plain SQL files, one per change to its own tables, which `bun voltis db:migrate` runs, the basic support the MVP ships until full migrations land ([Migrations](../database/migrations.md)). |
| `env.schema.ts` | Every environment variable the app relies on, declared with its type, and validated at boot ([Environment variables](../config/env.md)). |
| `modules/` | The feature modules, one folder each ([below](#modules--one-folder-per-feature)). |
| `shared/` | What the modules share: the base classes they extend, app-wide middleware, the shared module, and tables no single module owns ([below](#shared--what-the-modules-share)). |
| `public/` | The one folder whose files a browser can request: a file there is served at its path under the folder, so `public/favicon.ico` is `/favicon.ico`. A front-end build is written to `public/build/`, which the template's `.gitignore` ignores. |
| `tsconfig.json`, `tsconfig.server.json` | The compiler options and the `@` aliases are in `tsconfig.json`, which Bun reads when it runs the app. It checks no files itself: it names the app's two type-checks, `tsconfig.server.json` for the server's code and `tsconfig.resources.json` for the browser's, so an editor gives each file the settings of the one that holds it. The server's code is checked with `bun run typecheck:server`, which runs `tsc --noEmit -p tsconfig.server.json`; a bare `bunx tsc` at the app's root checks nothing. Its type-checking settings are yours to change, and its compile settings stay as the app was made with them ([Type-checking](./running-your-app.md#type-checking)). |
| `vite.config.ts`, `tsconfig.resources.json` | The front end: the Vite config that builds the browser code in the `resources/` folders, and that code's own type-check, run with `bun run typecheck:resources`. An app with no front end deletes both, with the `resources/` folders, the shell view and its routes, and the line in `tsconfig.json` that names `tsconfig.resources.json`; `build` and `dev` then skip the front end and say so. |
| `package.json` | The app's dependencies and scripts. It also names the Bun the app runs on: the supported range in `engines.bun`, and `@types/bun` pinned to the version Voltis is tested on ([The Bun version](./running-your-app.md#the-bun-version)). |
| `AGENTS.md`, `CLAUDE.md` | Guidance for AI coding agents. `AGENTS.md`, which agents read, holds the app's own notes and points to the guidance Voltis ships in `node_modules/voltis/agents/`. `CLAUDE.md` loads both for Claude Code. Each release of `voltis` updates the framework's guidance, so neither file needs changing when the app upgrades. |
| `storage/` | Files the app writes while it runs. The shipped logging settings write `storage/logs/app.log`; the folder is created, and checked to be writable, when the app boots. Running the server also records the running instance under `storage/framework/`. The template's `.gitignore` ignores the folder's contents. |

**Every file in `config/` is part of the app.** Each file is read at boot by the module that owns it, and a missing one fails the boot with that module's `*ConfigMissingError` rather than starting half-configured. Keep every file the template ships, even for a feature you do not use yet ([Config and env in production](../deployment/config-and-env-in-production.md)).

**Configuration is read through `config()`, never from the environment directly.** `env()` reads a validated variable, and only inside `env.schema.ts` and `config/*.ts`; everywhere else reads the resulting value with `config('database.default')`. Nothing in an app reads `process.env` or `Bun.env`.

---

## `modules/` — one folder per feature

A module is a folder under `modules/` holding exactly one `*Module.ts`, named after the folder by convention, whose class extends `Module` from `voltis/system`:

```tree
modules/
  Blog/
    BlogModule.ts                         ← discovered at boot
    …                                     ← a tier-1 module uses only the folders it needs
  Orders/
    OrdersModule.ts                       ← discovered at boot
    config/                               ← the module's config defaults
    Domain/
      Entities/                           ← aggregate roots and the entities they own
      ValueObjects/                       ← immutable values that validate themselves
      Events/                             ← domain events the roots record
      Exceptions/                         ← business-rule violations
      Services/                           ← domain logic that fits no single entity
    Application/
      Actions/PlaceOrder/                 ← PlaceOrderAction.ts and PlaceOrderHandler.ts
      Queries/GetCustomerOrders/          ← GetCustomerOrdersQuery.ts and its handler
      Contracts/                          ← the interfaces the use cases depend on
      DTOs/                               ← readonly data shapes, with no behaviour
      Events/                             ← application events, and the module's publisher
      Listeners/                          ← listeners and subscribers
      Services/                           ← application services
      Exceptions/                         ← application-layer failures
      Jobs/                               ← queued work, with its exception handlers in Exceptions/
      Mail/                               ← mail classes, with their mail views in Mail/Views/
        Views/                            ← mail views, the HTML body of each mail
          Layouts/                        ← the module's own mail layouts
          Components/                     ← the module's own mail components
    Infrastructure/
      Persistence/
        Schema/                           ← the module's table() declarations
        OrderRepository.ts                ← implements a contract from Application/Contracts/
      Services/                           ← adapters, clients and exporters
      Validation/Rules/                   ← the module's own validation rules
      Providers/OrdersServiceProvider.ts  ← binds each contract to its implementation
    Interface/
      Controllers/                        ← controllers, with their exception handlers in Exceptions/
      Routes/
        orders.routes.ts                  ← the server's routes
        orders.pages.ts                   ← the pages' addresses, read by both sides
      Requests/                           ← validate what a request sends, beside the plain input types a page reads
      Resources/                          ← shape API responses, beside the plain JSON types a page reads
      Views/                              ← server-rendered pages, layouts and components
        Components/                       ← pieces several of its pages place
      Commands/                           ← console commands
      Middleware/
      Facades/
      Session/                            ← the values the module keeps in the session
      Exceptions/                         ← module-scoped exception handlers
    resources/                            ← the module's browser code, which Vite builds
      routes.ts                           ← the module's pages, for the Vue router
      pages/                              ← Vue pages
      components/                         ← Vue components its pages share
      assets/                             ← images, fonts and other files its pages import
```

The framework discovers every module at boot and calls its `register()` hook, then every module's `boot()` hook, where a module registers its routes. [Modules](../core-concepts/modules.md) covers the class, its hooks and the discovery rules.

Inside, a module keeps its code in layer folders:

- **`Domain/`** — the business rules: entities, aggregate roots, value objects, domain events, domain exceptions and domain services ([The domain model](../core-concepts/domain-model.md)).
- **`Application/`** — the use cases: actions and queries with their handlers, application services, contracts and DTOs ([The application layer](../core-concepts/application-layer.md)), the jobs the queue runs, in `Application/Jobs/`, with a job's own exception handlers in `Application/Jobs/Exceptions/` ([Jobs](../queue/jobs.md)), and the emails the module sends, in `Application/Mail/`: its mail classes, with their mail views in `Application/Mail/Views/` ([Mail](../mail/index.md)). Mail is sent from handlers, listeners and jobs, which never import `Interface/`, so a mail view lives under `Application/` beside its mail class, though it renders HTML as a page's view does.
- **`Infrastructure/`** — the technology: table declarations, repositories, read models, adapters, the module's own validation rules ([Custom rules](../validation/custom-rules.md)), and the service provider that binds the module's contracts.
- **`Interface/`** — the ways in: controllers, routes, requests, resources, console commands, middleware and facades, the module's session schemas, in `Interface/Session/` ([Session schemas](../session/schemas.md)), and its server-rendered pages, in `Interface/Views/` ([Views](../views/index.md)).
- **`resources/`**, lowercase, beside the layers — the module's browser code: its Vue pages and components, and the files they import, which Vite builds ([The front end](../frontend/index.md)).

**`resources/` is everything the browser runs; `Interface/Views/` is everything the server renders.** A module can have either, or both. `resources/` is not `Interface/Resources/`, which holds the server's API resources.

A module uses only the folders it needs. A module that reads and writes a few tables can do without domain classes altogether, as the Blog module does; one with real business rules, such as Orders, fills every layer. What goes where, and the rules between the layers, are on [Module structure](../architecture/module-structure.md).

**Some folders are read by the framework itself**, so a file outside them is not found:

- console commands are discovered under `modules/<Name>/Interface/Commands/` and `shared/Interface/Commands/` ([Commands](../console/commands.md));
- `bun voltis schema:validate` checks the table declarations under `modules/<Name>/Infrastructure/Persistence/Schema/` and `shared/Infrastructure/Persistence/Schema/` ([Validating schemas](../database/schema/validating-schemas.md));
- the generators write each kind of file into its folder ([Generators](../console/generators.md)).

---

## `shared/` — what the modules share

`shared/` holds what belongs to no single module:

```tree
shared/
  SharedModule.ts                 ← the shared module, discovered like a feature module
  Domain/
    Entity.ts
    AggregateRoot.ts
    ValueObject.ts
    DomainEvent.ts
  Application/
    Contracts/                    ← thin contracts several modules depend on (optional)
    Events/
      ApplicationEvent.ts
      Publisher.ts
    Handlers/Handler.ts
    Listeners/
      Listener.ts
      Subscriber.ts
    Services/Service.ts
    Jobs/Job.ts                   ← beside it, scheduled jobs no one module owns
    Mail/
      MailMessage.ts
      Views/                      ← mail views several modules use (optional)
        Layouts/
        Components/
  Infrastructure/
    Persistence/
      TableRepository.ts
      AggregateRepository.ts
      Schema/                     ← tables no single module owns
    Services/                     ← implementations of the app-wide contracts (optional)
    Validation/Rules/             ← validation rules several modules use (optional)
  Interface/
    Commands/ConsoleCommand.ts
    Middleware/                   ← app-wide middleware of the app's own
    Session/                      ← session schemas several modules read
    Facades/                      ← app-wide facades (optional)
    Exceptions/                   ← app-wide exception handlers (optional)
    Views/
      AppShellView.ts             ← the shell the Vue application starts in
      Layouts/                    ← layouts several modules' pages share (optional)
      Errors/                     ← error views the HTTP kernel maps (optional)
    Controllers/AppShellController.ts
    Routes/
      shell.routes.ts             ← the fallback route
      csrf.routes.ts              ← the route the browser's client asks for a CSRF token
  resources/                      ← the browser code the modules share
    main.ts
    App.vue
    router.ts
    client.ts
    PageRoute.ts
    app.css
    auth.ts                       ← who is signed in, and the router's guard
    UncaughtErrors.ts             ← what happens to an error no code caught
    components/                   ← components several modules' pages use
    pages/NotFound.vue
```

### The shared bases

A class of each kind below extends the app's own base, never the framework's directly. Each base is an empty subclass of its framework class, so a convention every class of that kind should share — a helper method, a default — has one home in the app. Other classes — modules, controllers, middleware, form requests, resources, exceptions and service providers — extend the framework's classes directly.

| Base | Extends | What extends it |
|---|---|---|
| `shared/Domain/Entity.ts` | `Entity` from `voltis/domain` | an entity, such as an order line |
| `shared/Domain/AggregateRoot.ts` | `AggregateRoot` from `voltis/domain` | an aggregate root, such as an order |
| `shared/Domain/ValueObject.ts` | `ValueObject` from `voltis/domain` | a value object, such as a SKU or an amount of money |
| `shared/Domain/DomainEvent.ts` | `DomainEvent` from `voltis/domain` | a domain event, such as `OrderPlaced` |
| `shared/Application/Handlers/Handler.ts` | `Handler` from `voltis/application` | an action or query handler |
| `shared/Application/Services/Service.ts` | `Service` from `voltis/application` | an application service |
| `shared/Application/Events/ApplicationEvent.ts` | `ApplicationEvent` from `voltis/application` | an application event, such as `OrderShippedEvent` |
| `shared/Application/Events/Publisher.ts` | `Publisher` from `voltis/application` | a publisher, declaring the domain events its module makes public |
| `shared/Application/Listeners/Listener.ts` | `Listener` from `voltis/application` | a listener, reacting to one kind of event |
| `shared/Application/Listeners/Subscriber.ts` | `Subscriber` from `voltis/application` | a subscriber, handling several events |
| `shared/Infrastructure/Persistence/TableRepository.ts` | `TableRepository` from `voltis/database` | a repository that hands out a table's rows ([Table repositories](../database/orm/table-repositories.md)) |
| `shared/Infrastructure/Persistence/AggregateRepository.ts` | `AggregateRepository` from `voltis/database` | a repository that maps rows to aggregate roots ([Aggregate repositories](../database/orm/aggregate-repositories.md)) |
| `shared/Interface/Commands/ConsoleCommand.ts` | `Command` from `voltis/console` | a console command |
| `shared/Application/Jobs/Job.ts` | `Job` from `voltis/application` | a queued job |
| `shared/Application/Mail/MailMessage.ts` | `MailMessage` from `voltis/mail` | a mail class, one kind of email the app sends ([Mail classes](../mail/mail-classes.md)) |

The repository bases take the same type parameters as the framework's and pass them on: `TableRepository<TableType, RowType>`, whose row type defaults to the table's writable row, and `AggregateRepository<TableType, RootType, PartsType>`, whose parts default to none. A class imports its base through the `@shared/*` alias:

```typescript
// Illustrative — a table repository at its smallest, over the shared base
import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

export class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;
}
```

**The shared `AggregateRoot` does not extend the shared `Entity`.** Both extend the framework's classes directly, so a method added to `shared/Domain/Entity.ts` does not reach aggregate roots. Add anything every root should share to `shared/Domain/AggregateRoot.ts` as well.

### What else lives in `shared/`

- **`SharedModule.ts`** is a module like any other, discovered at boot. The template's registers the app-wide middleware groups; its `register()` is also where an app binds its app-wide contracts, and a `schedule()` hook added to it declares the scheduled jobs no one module owns, with their job classes in `shared/Application/Jobs/` ([Scheduling](../queue/scheduling.md)).
- **`Interface/Middleware/`** holds middleware every module uses ([Middleware groups](../core-concepts/middleware-groups.md)).
- **`Interface/Session/`** holds the session schemas several modules read, such as a notice any module can flash for the next page. A module's own schemas live in its `Interface/Session/` ([Session schemas](../session/schemas.md#where-schemas-live)).
- **`Interface/Views/AppShellView.ts`**, with `Interface/Controllers/AppShellController.ts` and `Interface/Routes/shell.routes.ts`, is the Vue application's shell: the one HTML page every page address answers with, the controller that returns it, and the fallback route, which answers a page address no route has with the shell and a `404`.
- **`Interface/Routes/csrf.routes.ts`** registers `GET /data/csrf-token`, in the web group, which the browser's client asks for the session's CSRF token before its first request that needs one, since the pages open outside the web group ([CSRF protection](../session/csrf.md#how-a-page-gets-the-token)).
- **`resources/`** holds the browser code the modules share: the front end's entry (`main.ts`), its root component, the Vue router that gathers each module's pages, the client pages call the app through, who is signed in (`auth.ts`), what happens to an error no code caught (`UncaughtErrors.ts`), components several modules use, and the not-found page. A module's own pages live in its `resources/` folder. Nothing under a `resources/` folder runs on the server.
- **`Infrastructure/Persistence/Schema/`** holds the table declarations no single module owns. A table that belongs to one module is declared in that module.
- **Optional folders** an app creates when it needs them: `shared/Interface/Exceptions/` for app-wide exception handlers, `shared/Interface/Facades/` for app-wide facades, `shared/Interface/Views/Layouts/` and `shared/Interface/Views/Errors/` for the layouts and error views several modules' pages use ([Views](../views/index.md#where-views-live)), `shared/Infrastructure/Validation/Rules/` for validation rules several modules use ([Custom rules](../validation/custom-rules.md)), `shared/Application/Mail/Views/` for the mail layouts and components several modules' mail views use, in its `Layouts/` and `Components/` folders ([Mail views](../mail/mail-views.md)), and `shared/Application/Contracts/` with `shared/Infrastructure/Services/` for a thin contract several modules depend on ([Module structure — App-wide contracts](../architecture/module-structure.md#app-wide-contracts)).

**`shared/` never holds an aggregate.** `shared/Domain/AggregateRoot.ts` is the class a root extends, not a root: every aggregate root, and its repository, belongs to the module whose rules it carries ([Module structure — Aggregates belong to a module](../architecture/module-structure.md#aggregates-belong-to-a-module)).

---

## What a new app starts with

A new app is made by `bun create voltis`, which copies the starter in the Voltis repository's `packages/create-voltis/template/` ([Installation](./installation.md)). Beside the bootstrap files, the `config/` files and the shared bases above, it ships two modules: `Welcome`, the front page, in the shape every module takes, and `Users`, the [starter kit](../auth/starter-kit.md), with the pages and routes for signing up, signing in and out, verifying an email address, resetting a forgotten password, and changing a password or an email address. The `Welcome` module:

```tree
modules/
  Welcome/
    WelcomeModule.ts
    Domain/
      Events/README.md              ← placeholder note
    Application/
      Jobs/README.md                ← placeholder note
    Infrastructure/
      .gitkeep
    Interface/
      Controllers/WelcomeController.ts
      Resources/WelcomeJson.ts      ← the type of the JSON the page reads
      Routes/welcome.routes.ts
      Routes/welcome.pages.ts       ← the page's address, read by both routers
    resources/
      routes.ts                     ← the module's pages, for the Vue router
      pages/Welcome.vue             ← the welcome page
      assets/voltis-logo.png
```

Its `boot()` registers two routes: `GET /`, named `welcome`, which answers with the shell the Vue application starts in, and `GET /data/welcome`, which answers with the JSON the welcome page shows. Its `register()` binds nothing, since the controller has no dependencies. `bun create voltis` has already installed the dependencies, written `.env` and set the app's key in it, so its first run is:

```bash
bun run dev                 # bun voltis dev: the server and Vite's development server
```

Then the address `bun run dev` prints, `http://127.0.0.1:3000/`, shows the welcome page. The page is a Vue component, and it reads the application's name from `/data/welcome`:

```
{"applicationName":"my-app","environment":"development"}
```

The welcome page needs no database. Its routes, and every page's route, sit outside the web group, which starts a session, and sessions are stored in the database. Signing in needs one: until its tables exist, the sign-in page lists what is left to set up, in development ([Authentication quick start](../auth/quick-start.md)).

- **`Interface/`** holds the routes and the controller, and **`resources/`** the page, written for the browser.
- **`Domain/Events/README.md` and `Application/Jobs/README.md`** are placeholder notes. Domain events go in `Domain/Events/`, and the commit that writes their aggregate releases them to their listeners; queued work goes in `Application/Jobs/` ([Jobs and Queues](../queue/index.md)).
- **`Infrastructure/`** is empty, holding only a `.gitkeep`.

The module is a starting point, not a feature: build your first module beside it, then delete it. A module of your own starts with its folder and its `<Name>Module.ts`, written by hand as [Building a module — The module](../database/orm/building-a-module.md#the-module) shows, since no generator writes a module (`create:module` is *Not yet implemented*). The generators then fill it in, such as `bun voltis create:controller PostController --module=Blog` or `bun voltis create:table Posts --module=Blog`: each refuses a `--module` that is not a folder under `modules/`, and with no `--module` it targets the only module there is, or, run interactively, asks which one. The [Generators](../console/generators.md) page lists every file they write.

The `shared/` bases ship empty, and so does `shared/Infrastructure/Persistence/Schema/`. A new app has no `shared/Application/Contracts/` or `shared/Infrastructure/Services/`: an app adds them with its first app-wide contract.

---

## Import aliases

An app's code imports through these paths: `voltis/*` from the installed `voltis` package, and the `@` aliases its `tsconfig.json` maps:

| Import | Resolves to | Used for |
|---|---|---|
| `voltis/*` | the framework's public API, one path per module: `voltis/http`, `voltis/database`, `voltis/domain`, `voltis/application`, `voltis/system`, … | every framework class and helper |
| `@modules/*` | `modules/*` | one module's file from another layer or another module: `@modules/Orders/Domain/Entities/Order` |
| `@shared/*` | `shared/*` | the shared bases and app-wide wiring: `@shared/Application/Handlers/Handler` |
| `@config/*` | `config/*` | the config files |
| `@bootstrap/*` | `bootstrap/*` | the bootstrap files |
| `@app/*` | the app's root | anything else at the root |

A relative path is used only between files in one directory (`./PlaceOrderAction`). `#voltis/*` is the framework's own, for its internal files; an app cannot import through it.

---

## The example app

The repository's `apps/example-app/` is a populated app in the same structure, and the reference for how a real one looks:

- **`modules/Calendar/`** fills every layer: an aggregate root with value objects, an action and a query with their handlers, contracts with their read model and service provider, a console command, middleware, facades and resources. Its writes go through an aggregate repository.
- **`modules/DatabaseDemo/`** reads and writes through a table repository injected straight into its controller, with a relation and resources.
- **`modules/Calendar/resources/`** is a Vue application's pages beside the module's server routes, and `modules/Calendar/Interface/Views/SubscribeView.ts` a server-rendered form beside them.
- **`modules/Streaming/`** is a server-rendered page with a front-end script of its own, loaded with `assets()`.
- **`modules/Calendar/Application/Mail/`** holds an event reminder email, a mail class and its mail view, which the module's mail demo page previews, sends and queues.
- **`shared/`** carries the same bases as a new app, with app-wide exception handlers in `shared/Interface/Exceptions/`, the site's layout and its error views in `shared/Interface/Views/`, and the mail layout and button every mail view uses in `shared/Application/Mail/Views/`.

---

## What to watch

- **A file outside the folders the framework reads is not discovered.** A command outside `Interface/Commands/` is not discovered, and runs only when listed in the `commands` field of `bootstrap/ConsoleKernel.ts`; a table declared outside `Infrastructure/Persistence/Schema/` is typed and usable but never checked by `schema:validate`.
- **A module's `*Module.ts` sits directly inside its folder, and there is one per folder.** A second one fails the boot, as does a module file that exports no class extending `Module`; one placed deeper, such as `modules/Blog/Admin/AdminModule.ts`, is not discovered at all ([Modules](../core-concepts/modules.md)).
- **A method added to the shared `Entity` does not reach aggregate roots.** Add it to the shared `AggregateRoot` too.
- **A missing `config/*.ts` file stops the boot.** Deploy the whole folder.

---

## Related

- [Installation](./installation.md) — making an app with `bun create voltis`, and what the command sets up.
- [Quick start](./quick-start.md) — the first run, and a first page of your own.
- [Running your app](./running-your-app.md) — developing with `bun run dev`, building, and removing the front end.
- [The front end](../frontend/index.md) — the browser code under the `resources/` folders.
- [Views](../views/index.md) — the server-rendered pages under `Interface/Views/`.
- [Module structure](../architecture/module-structure.md) — the layers inside a module, which may import which, and where contracts live and are bound.
- [Domain-driven design and MVC](../architecture/ddd-and-mvc.md) — the ideas behind the structure, explained from the start, and where each kind of code goes.
- [Building a module](../database/orm/building-a-module.md) — a guided build of one module, from a table and a controller to a domain model.
- [Modules](../core-concepts/modules.md) — the `Module` class, its hooks, discovery and service providers.
- [Configuration](../config/index.md) — `env.schema.ts`, the `config/*.ts` files, `env()` and `config()`.
- [Generators](../console/generators.md) — the `create:*` commands, and which folder each writes into.
- [ORM](../database/orm/index.md) — the table and aggregate repositories the shared persistence bases are for.
- [Production builds](../deployment/production-builds.md) — `bun voltis build --minify`, and the bundled `dist/main.compiled.js` it writes.
- [Building with AI agents](./ai-agents.md) — what `AGENTS.md` and `CLAUDE.md` point an agent to.
- [Jobs and Queues](../queue/index.md) — the jobs in `Application/Jobs/`, `bootstrap/JobKernel.ts`, `config/queue.ts` and the `schedule()` hook.
- [Sessions](../session/index.md) — the session schemas in `Interface/Session/`, `config/session.ts`, and the session table.
- [Mail](../mail/index.md) — the mail classes and mail views in `Application/Mail/`, the shared `MailMessage` base, and `config/mail.ts`.

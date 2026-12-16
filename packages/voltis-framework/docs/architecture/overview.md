# Architecture overview

A Voltis app is one Bun process in three layers: the framework at the bottom, your app's modules on top of it, and three ways in, which are HTTP requests, console commands and queued jobs. Each way in has a kernel of its own. This page maps those layers and how an app boots, and points to the page that covers each part in depth.

## The layout

```mermaid
flowchart TD
    subgraph WaysIn["Three ways in, each with a kernel in bootstrap/"]
        direction LR
        Http["HTTP requests<br/>HttpKernel"]
        Console["Console commands<br/>ConsoleKernel"]
        Jobs["Queued jobs<br/>JobKernel"]
    end

    subgraph App["Your app"]
        direction LR
        Modules["modules/<br/>one folder per feature"]
        Shared["shared/<br/>bases and app-wide code"]
    end

    subgraph Voltis["Voltis"]
        direction LR
        FrameworkModules["Framework modules<br/>Http, View, Database, Queue, Mail, Auth, …"]
        Core["Container, configuration, logging"]
    end

    Bun["Bun"]

    WaysIn --> App
    App --> Voltis
    Voltis --> Bun
```

- **Bun** runs everything: the HTTP server, the console, the queue workers, and your TypeScript, which runs from source with no compile step in development.
- **Voltis** is a set of framework modules, each owning one concern and imported through its own `voltis/*` path, over the service container, configuration and the logger.
- **Your app** is a set of feature modules under `modules/`, each with its own layers, and `shared/`, which holds what the modules have in common.
- **The three ways in** reach your modules through a kernel each, in `bootstrap/`, where the app declares what applies to that way in: middleware, exception handlers, error pages and commands.

## The three ways in

| | Started by | Its kernel | Runs |
|---|---|---|---|
| HTTP | `bun run dev` in development; `bun main.ts`, or the built bundle, in production | `bootstrap/HttpKernel.ts`: global middleware, exception handlers and error views | each request in a scope of its own |
| Console | `bun voltis <command>` | `bootstrap/ConsoleKernel.ts`: commands registered by hand, exception handlers and aliases | each command in a scope of its own |
| Jobs | a queue worker, `bun voltis queue:work`, or the supervisor, `bun voltis queue:start` | `bootstrap/JobKernel.ts`: exception handlers | each attempt at a job in a scope of its own |

`main.ts` is the one entry for all three. It calls `createApplication()` in `bootstrap/App.ts`, which builds the app with its three kernels, then `runFromCommandLine()`, which serves HTTP or runs the command it was given. A worker is a command too. A few of the framework's commands, such as the generators and `queue:stop`, run without booting the app, so they work when the app would not boot.

A scope belongs to one request, one command or one attempt at a job. A request-scoped service is built once for it and disposed with it, and it has a unit of work of its own, so what one request stages is never written by another. [Request lifecycle](./request-lifecycle.md) follows a request through its scope, and [Where state lives](../database/orm/where-state-lives.md) says what each scope keeps.

## The framework's modules

Each concern of the framework is a module with its own import path. You import from these paths only.

| Import path | What it holds |
|---|---|
| `voltis/system` | `App`, `Module` and `ServiceProvider`, the classes an app and its modules are built from, and `app()` ([Modules](../core-concepts/modules.md)) |
| `voltis/container` | The service container, and the slots a facade is built on ([Service container](../core-concepts/service-container.md)) |
| `voltis/config` | Reading configuration with `config()`, and the environment schema ([Configuration](../config/index.md)) |
| `voltis/logging` | The logger: channels, processors, transports and the masking of secrets ([Logging](../logging/index.md)) |
| `voltis/exceptions` | `ExceptionHandler`, `ExceptionReport`, `DomainException` and `AppException` ([Exception handling](../core-concepts/exception-handling.md)) |
| `voltis/http` | Requests, responses, controllers, middleware, resources and the HTTP kernel ([HTTP](../core-concepts/http/index.md)) |
| `voltis/routing` | The router and route groups ([Routing](../core-concepts/routing.md)) |
| `voltis/view` | Server-rendered views and their templates ([Views](../views/index.md)) |
| `voltis/client` | The browser client a page's scripts call the app with ([The browser client](../frontend/client.md)) |
| `voltis/vite` | The Vite plugin, for `vite.config.ts` only ([Assets and Vite](../frontend/assets-and-vite.md)) |
| `voltis/session` | Sessions and their schemas ([Sessions](../session/index.md)) |
| `voltis/auth` | Users, sign-in, password resets, email verification and magic links ([Authentication](../auth/index.md)) |
| `voltis/validation` | Schemas, fields and rules for input ([Validation](../validation/index.md)) |
| `voltis/database` | Connections, SQL, the query builder, table declarations and repositories ([Database](../database/index.md)) |
| `voltis/pagination` | Pages of rows, with their links and JSON envelope ([Pagination](../pagination/index.md)) |
| `voltis/domain` | `Entity`, `AggregateRoot`, `ValueObject`, `DomainEvent` and `Identity` ([The domain model](../core-concepts/domain-model.md)) |
| `voltis/application` | `Service`, `Handler`, `Job`, `Listener`, `Subscriber`, `ApplicationEvent` and `Publisher` ([The application layer](../core-concepts/application-layer.md)) |
| `voltis/events` | Events and the dispatcher that delivers them ([Events](../events/index.md)) |
| `voltis/job` | What a job runs with: `JobContext`, `JobOutcome`, `Backoff` and `JobExceptionHandler` ([Jobs](../queue/jobs.md)) |
| `voltis/queue` | Queueing, workers, the supervisor and scheduled jobs ([The queue](../queue/index.md)) |
| `voltis/mail` | Mail classes, mail views, and sending or queueing them ([Mail](../mail/index.md)) |
| `voltis/hashing` | Password hashing, HMAC, tokens and secure random values ([Hashing](../hashing/index.md)) |
| `voltis/encryption` | Encryption and signing ([Encryption](../encryption/index.md)) |
| `voltis/datetime` | `Instant`, `LocalDate`, `ZonedDateTime`, `Duration` and `Clock` ([Date and time](../datetime/index.md)) |
| `voltis/console` | Console commands, with their arguments, options and output ([The console](../console/index.md)) |
| `voltis/server` | The HTTP server's errors ([The HTTP server](../servers/http.md)) |
| `voltis/utilities` | `Result`, `ByteSize` and the other small value types ([Utilities](../README.md#utilities)) |

The framework registers its own modules as the app boots, in a fixed order, and shuts them down in the reverse order. An app never registers one ([Framework modules](./framework-modules.md)). Its services reach your code through constructor injection, or through a facade or helper where there is no constructor, such as `config()` or `Mail.to(...)`.

## Your app

```tree
main.ts                     ← the one entry, for HTTP, the console and workers
bootstrap/                  ← App.ts and the three kernels
config/                     ← the app's settings, one file per area, each required
env.schema.ts               ← the environment variables, checked at boot
modules/
  <Name>/                   ← one feature: its layers, routes and pages
    <Name>Module.ts         ← found by the boot, with no registration
shared/                     ← the bases your classes extend, and app-wide code
  SharedModule.ts
public/                     ← files served as they are
vite.config.ts              ← the front end's build
…                           ← database/migrations/, storage/ and the tsconfig files
```

A module keeps its code in layers: `Domain/` for the business rules, `Application/` for the use cases, `Infrastructure/` for the database and other services, and `Interface/` for the ways in, with its browser code in `resources/`. Dependencies point inward, towards the domain ([Module structure](./module-structure.md)). [Project structure](../getting-started/project-structure.md) shows the whole tree, and [Domain-driven design and MVC](./ddd-and-mvc.md) explains the ideas behind the layers.

## How an app boots

Every way in boots the app the same way, in this order:

1. The environment is checked against `env.schema.ts`, and `config/*.ts` is loaded. A variable that fails its check, or a missing config file, stops the boot.
2. The dependency map is built. In development, Voltis reads your source with the TypeScript compiler to learn what each class's constructor takes; a production build reads the map the build wrote.
3. The framework's modules register their services.
4. Your modules are found (`modules/<Name>/<Name>Module.ts` and `shared/SharedModule.ts`), and what their `config()` hooks contribute is merged into the configuration.
5. The framework's modules boot.
6. Your modules' `register()` hooks run, then their `events()` hooks, then their `schedule()` hooks.
7. The dependency graph is checked below every binding, listener and scheduled job, so a wiring mistake stops the boot rather than failing a request.
8. Your modules' middleware groups and aliases are registered, then their `boot()` hooks run, where routes are declared.
9. The routes are compiled, and the way in starts: the server listens, the command runs, or the worker takes jobs.

Shutdown runs the other way: the server stops taking requests and drains the ones in flight, your modules' `shutdown()` hooks run in reverse order, and the framework's modules close last ([Modules — Module lifecycle order](../core-concepts/modules.md#module-lifecycle-order), [Shutdown](../system/shutdown.md)).

## Development and production

- **In development,** `bun run dev` runs your source as it is, starts the server again when a file changes, and runs Vite's development server beside it for the front end ([Running your app](../getting-started/running-your-app.md)).
- **In production,** `bun run build` builds the front end, then bundles the server into `dist/main.compiled.js`, with a registry of your classes in place of the scan. The bundle's class names are shortened, which is why some of the [conventions](./conventions.md) exist ([Production builds](../deployment/production-builds.md)).

---

## Related

- [Framework conventions](./conventions.md) — the names, files, exports and imports a Voltis app follows, and which of them the framework relies on.
- [Domain-driven design and MVC](./ddd-and-mvc.md) — the two ideas an app is built on, and where each kind of code goes.
- [Module structure](./module-structure.md) — a module's layers, which may import which, and where contracts live.
- [Request lifecycle](./request-lifecycle.md) — one request from the socket to the response, through the middleware and the exception handlers.
- [Dependency injection](./dependency-injection.md) — how the container learns what to inject from your source, and the order it resolves in.
- [Project structure](../getting-started/project-structure.md) — the whole tree of an app, and what a new app starts with.

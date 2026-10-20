# Voltis Example App

This is the official Voltis example application. It serves two purposes:

1. **Framework showcase** — a production-style working app demonstrating real Voltis usage patterns and features.
2. **Development sandbox** — the primary environment for exercising and validating framework features during active development.

The structure follows Voltis's opinionated **MVC + DDD hybrid** architecture. This document explains that structure so you can understand how a Voltis application is organised and why.

---

## Running the app

```bash
bun voltis serve        # boot the app and start the HTTP server
bun voltis list         # every available console command
bun voltis calendar:sync --dry-run   # the showcase console command
```

The package scripts (`bun run dev`, `bun run start`) remain as thin wrappers over the same entry points.

The server starts on `http://localhost:80` by default. Test routes:

- `GET /health`
- `GET /calendar-facade-demo`
- `GET /calendar`
- `GET /calendar/:id`
- `POST /calendar`
- `DELETE /calendar/:id`
- `GET /api/calendar`
- `POST /api/calendar`
- `GET /api/calendar/:id`
- `GET /api/calendar/export`
- `DELETE /api/calendar/:id`

---

## The architecture: MVC + DDD hybrid

Most JavaScript and PHP frameworks use MVC with Active Record — the model is both the database row and the business logic. This works for small apps but becomes hard to maintain as complexity grows.

Voltis takes a different approach: **MVC on the outside, DDD on the inside**.

- The **Interface layer** (controllers, routes, middleware) is the familiar MVC surface.
- The **Application layer** (actions, queries, handlers, and the contracts they depend on) orchestrates work.
- The **Domain layer** (entities, value objects, events) holds pure business logic with no knowledge of the database.
- The **Infrastructure layer** (repositories, services) handles persistence and external APIs.

The key rule is that **dependencies point inward**, toward the domain:

```
Interface → Application → Domain
Infrastructure → Application, Domain  (implements Application's contracts; maps rows to and from domain objects)
Interface → Infrastructure            (the tier-1 path only: a table repository, or a table declaration)
```

Domain never knows about HTTP or the database. You can test your business rules without starting a server or touching a database.

---

## Top-level structure

```
apps/example-app/
│
├── main.ts                   Entry point — thin, just boots and runs the app
├── env.schema.ts             Typed env variables, validated and coerced at boot
│
├── bootstrap/
│   ├── App.ts                Constructs the App and wires the per-channel kernels
│   ├── HttpKernel.ts         HTTP-channel kernel: global middleware + exception handler mappings
│   ├── JobKernel.ts          Job-channel kernel (placeholder until the Job runtime module lands)
│   └── ConsoleKernel.ts      Console-channel kernel: explicit commands, exception handler mappings + aliases
│
├── config/
│   ├── app.ts                App name, environment, debug flag
│   ├── cors.ts               CORS rules consumed directly by the framework's HTTP runtime
│   ├── database.ts           Database connections, pooling, TLS and boot-check settings
│   ├── logging.ts            Logging channels, formatters, and levels
│   ├── mail.ts               Mail settings (stub until voltis/mail lands)
│   └── server.ts             Server runtime tunables (port, host, etc.)
│
├── shared/                   Cross-module primitives. Only things used by multiple modules live here.
│   ├── SharedModule.ts       Entry point for the shared module — auto-discovered alongside feature modules
│   ├── Application/
│   │   ├── Handlers/
│   │   │   └── Handler.ts    Base for handlers — carries out one action or answers one query
│   │   ├── Jobs/
│   │   │   └── Job.ts        Base class for queued/background jobs
│   │   └── Services/
│   │       └── Service.ts    Base for application services — coordination that is neither a domain rule nor an adapter
│   ├── Domain/
│   │   ├── Entity.ts         Base for all domain entities — has an id, equals()
│   │   ├── ValueObject.ts    Base for value objects — immutable, self-validating, no id
│   │   ├── AggregateRoot.ts  Extends Entity — cluster entry point, holds domain events
│   │   └── DomainEvent.ts    Base for domain events raised by aggregates
│   ├── Infrastructure/
│   │   └── Persistence/
│   │       ├── AggregateRepository.ts  App-level base for repositories that map rows to aggregate roots (toDomain / toRow)
│   │       ├── TableRepository.ts      App-level base for repositories that hand back a table's rows as tracked objects
│   │       └── Schema/                 Shared table() declarations, scanned by schema:validate like a module's
│   └── Interface/
│       ├── Commands/
│       │   └── ConsoleCommand.ts        Base class for CLI commands
│       ├── Middleware/                  App-wide middleware shared across modules
│       │   ├── ApiMiddleware.ts
│       │   ├── AuthMiddleware.ts
│       │   └── WebMiddleware.ts
│       └── Exceptions/                  Global userland exception handlers (declared on HttpKernel)
│           ├── ValidationExceptionHandler.ts
│           └── AuditExceptionHandler.ts
│
├── storage/
│   └── logs/                 Log files written by the framework's logging module
│
└── modules/                  Where your application lives. Each module is self-contained.
    └── Calendar/             Example module — see detailed breakdown below
```

`bootstrap/App.ts` only constructs the `App` and supplies the per-channel kernels. CORS lives in `config/cors.ts` and is read directly by the framework. Routes are not wired here — each module registers its own routes from its `boot()` hook, and the framework auto-discovers modules at startup.

---

## The module structure

Every feature of your application lives inside a module. A module is a self-contained vertical slice of the system. It has its own domain, application logic, infrastructure, and interface.

The Calendar module is the working example in this app:

```
modules/Calendar/
│
├── CalendarModule.ts         Module entry point. Voltis auto-discovers this file at boot.
│                             register() — explicit DI bindings (interface → concrete only)
│                             boot()     — runs after all modules register, safe to resolve services
│
├── config/
│   └── calendar.ts           Module-level config defaults, merged with global config
│
├── Domain/                   Pure business logic. No imports from Infrastructure.
│   ├── Entities/
│   │   └── CalendarEvent.ts  The aggregate root. Owns business rules and raises domain events.
│   ├── ValueObjects/
│   │   ├── EventDate.ts      The event's date and time on the calendar, a LocalDateTime
│   │   └── EventTitle.ts     A non-empty string wrapper — enforces title constraints
│   ├── Events/
│   │   └── CalendarEventCreated.ts   Raised when a new calendar event is created
│   └── Services/
│       └── CalendarEventConflictChecker.ts   Pure domain logic that doesn't belong on an entity
│
├── Application/              Orchestration layer. Coordinates the domain, through contracts Infrastructure implements.
│   ├── Actions/
│   │   └── CreateEvent/
│   │       ├── CreateEventAction.ts    Data object carrying the intent to create an event
│   │       └── CreateEventHandler.ts   Carries out the action: creates the event, stages it, commits
│   ├── Queries/
│   │   └── GetEvents/
│   │       ├── GetEventsQuery.ts       Data object carrying read parameters
│   │       └── GetEventsHandler.ts     Reads events as DTOs from the read model
│   ├── Contracts/
│   │   ├── CalendarEventReadModelInterface.ts   The read side the query depends on
│   │   ├── CalendarEventRepositoryInterface.ts  The repository contract the action depends on
│   │   └── CalendarSyncServiceInterface.ts      The sync service the job will depend on
│   ├── Jobs/
│   │   └── SyncCalendarJob.ts         Queued background job for async calendar work
│   └── DTOs/
│       └── CalendarEventDTO.ts        Plain data transfer object — no behaviour, no domain rules
│
├── Infrastructure/           Database, external services, and persistence details.
│   ├── Persistence/
│   │   ├── Schema/
│   │   │   └── CalendarEventsTable.ts     table() declaration — the row type is InferRow<typeof calendarEvents>
│   │   ├── CalendarEventRepository.ts         The tier-2 repository: maps each row to a CalendarEvent and back
│   │   └── InMemoryCalendarEventReadModel.ts  The read model, in memory: two fixed events, so the build smoke needs no database
│   ├── Providers/
│   │   └── CalendarServiceProvider.ts  Composition root: binds each Application contract to the class that implements it
│   └── Services/
│       ├── GoogleCalendarAdapter.ts    Implements CalendarSyncServiceInterface over the Google Calendar API
│       └── IcsFileExporter.ts         Exports calendar data as ICS files
│
└── Interface/                HTTP and CLI surface — the MVC part of the hybrid.
    ├── Controllers/
    │   ├── CalendarController.ts                 Handles HTTP requests, delegates to Application layer
    │   └── Exceptions/
    │       └── CalendarControllerExceptionHandler.ts  Per-controller exception handler
    ├── Commands/
    │   └── SyncCalendarCommand.ts     CLI command that triggers calendar sync
    ├── Middleware/                    Module-level middleware, aliases, and groups for calendar routes
    │   ├── CalendarAuthMiddleware.ts
    │   ├── CalendarAdminMiddleware.ts
    │   ├── CalendarPremiumMiddleware.ts
    │   ├── CalendarThrottleMiddleware.ts
    │   ├── CalendarMiddlewareAliases.ts
    │   └── CalendarMiddlewareGroups.ts
    ├── Routes/
    │   ├── calendar.routes.ts         Web routes for this module
    │   └── calendar-api.routes.ts     API routes for this module
    ├── Requests/
    │   └── CreateEventRequest.ts      Validates and parses incoming HTTP request data
    └── Resources/
        └── CalendarEventResource.ts   Shapes the API response — controls what gets exposed
```

---

## Core concepts explained

### Entity, row and model

Three words that are easy to blur.

An **Entity** lives in the Domain layer. It contains business rules and behaviour, has an identity (`id`), can raise domain events, and knows nothing about the database.

A **row** is a table's persistence shape as its `table()` declaration infers it — `InferRow<typeof calendarEvents>` — never a hand-written class. The repository is the only place that knows both: it uses `toDomain()` and `toRow()` to translate between them.

The **model** is the domain model as a layer — the M in MVC — not a class suffix. Voltis does not require ORM model classes: domain entities and value objects form the application's domain model, while the Schema declarations describe the database structure. The Calendar module shows the shape working: the domain layer under `Domain/`, the repository translating rows to entities, and the table declaration under `Schema/`.

```
CalendarEvent (Domain/Entity)                         — business rules, raises events
      ↕ translated by Repository
InferRow<typeof calendarEvents> (Infrastructure/Schema)  — the flat row shape
```

### ValueObject

A value object wraps a single piece of data with validation and meaning. It is immutable and has no identity — two value objects with the same value are considered equal.

A value object validates in a static `create()`; `reconstitute()` rebuilds one from stored data without re-checking it, so a rule added later never makes stored rows unloadable.

```typescript
// Without value objects — anything can be passed in
CalendarEvent.create("", someDate);

// With value objects — invalid data is rejected where the value is created
CalendarEvent.create(
    EventTitle.create('My Meeting'),                          // throws InvalidEventTitleException if blank
    EventDate.create(LocalDateTime.parse('2026-06-01T09:00:00')),
);
```

### AggregateRoot

An AggregateRoot is an entity that acts as the entry point for a cluster of related objects. External code only ever holds a reference to the root. The root enforces invariants across everything it owns.

`CalendarEvent` is an aggregate root. If it had attendees or recurrence rules, external code would never manipulate those directly — it would always go through `CalendarEvent`.

### Application Action vs CLI Command

These are completely different things, and the two words keep them apart.

An **Application Action** (`Application/Actions/`) is a data object carrying an intent to change state. It is paired with a Handler that carries it out. This is a CQRS pattern — it has nothing to do with the CLI.

A **CLI Command** (`Interface/Commands/`) is a command-line entrypoint, like an Artisan command in Laravel. It parses CLI input and delegates to Application handlers or Jobs.

```
CLI Command     →  invokes  →  Application Handler  →  uses  →  Domain
HTTP Controller →  invokes  →  Application Handler  →  uses  →  Domain
```

Both interfaces lead to the same Application layer.

### Domain events

When something significant happens in the domain, the aggregate records it as a domain event. Dispatching recorded events once their changes commit waits for the Events module.

```
CalendarEvent.create()         — records CalendarEventCreated on the event
repository.stage(event)        — stages the event for the handler's commit
this.commit()                  — writes it: one INSERT
listener reacts                — once the Events module dispatches it: a confirmation email, a search index update
```

Domain events decouple reactions from the action itself. The entity knows nothing about emails or search indexes.

### Repository pattern

All repositories follow a fixed inheritance chain, in one of two tiers:

```
voltis/database AggregateRepository / TableRepository   ←  finders, staging, and the commit that writes what was staged
        ↓
shared/Infrastructure/Persistence/AggregateRepository / TableRepository   ←  the app's own bases
        ↓
CalendarEventRepository   ←  an AggregateRepository over calendarEvents, mapping rows to CalendarEvent roots: toDomain + toRow
```

A `TableRepository` hands back a table's rows as tracked objects in the declared shape; an `AggregateRepository` maps each row to a domain aggregate root and back. Concrete repositories never extend a `voltis/database` class directly — they extend the shared app base, which gives you one place for behaviour every repository in the app shares. `bun voltis create:repository <Name> -m <Module> --table=<table>` scaffolds a table repository, and `--aggregate` an aggregate one.

Aggregates always belong to a module: the shared tree holds the bases they extend, never a root of its own. An aggregate several modules need gets a module of its own, and the others refer to it by id — see [Modules — aggregates belong to a module](../../packages/voltis-framework/docs/core-concepts/modules.md#aggregates-belong-to-a-module).

Calendar's handlers depend on contracts in its `Application/Contracts/`, which Infrastructure implements and `CalendarServiceProvider` binds — see [Modules — contracts belong to the Application layer](../../packages/voltis-framework/docs/core-concepts/modules.md#contracts-belong-to-the-application-layer). Calendar reads through a separate contract, `CalendarEventReadModelInterface`, bound to `InMemoryCalendarEventReadModel`: two fixed events, so the e2e build smoke drives the module with no database. Its writes go through the real `CalendarEventRepository`. The DatabaseDemo module shows the other tier live: `DemoUserRepository`, a `TableRepository` with each user's team as a `belongsTo()` relation, injected straight into `DemoUserController` with no interface between.

### Declaring tables

Tables are declared with `table()` under `Infrastructure/Persistence/Schema/`, one `<Name>Table.ts` per table exporting a camelCase reference (`CalendarEventsTable.ts` exports `calendarEvents`). That directory is the one `bun voltis schema:validate` scans, checking every declaration against the others — a table declared twice, a foreign key pointing at columns that are not a key, an enum type with two value lists. `bun voltis create:table <name> -m <Module>` scaffolds a file there (`--shared` for the shared tree, `--uuid` for a uuid key). An inline `table()` anywhere else is legal and typed but invisible to the scan — keep it for ad hoc use. Nothing emits DDL yet: the Postgres tables are kept in step with the declarations by hand until migrations ship. The framework's [Schema documentation](../../packages/voltis-framework/docs/database/schema/index.md) covers declarations, keys and relations, schema files and `schema:validate` in full.

---

## Import aliases

Path aliases keep imports clean and prevent fragile deep relative paths like `../../../shared/Domain/Entity`.


| Alias              | Points to                            | When to use                           |
| ------------------ | ------------------------------------ | ------------------------------------- |
| `voltis/http`      | Framework HTTP public API            | HTTP kernel, requests, responses      |
| `voltis/system`    | Framework system public API          | `App` and system utilities            |
| `voltis/console`   | Framework console public API         | `ConsoleKernelDefinition` and console types |
| `voltis/job`       | Framework job public API             | `JobKernelDefinition` and job types         |
| `voltis/logging`   | Framework logging public API         | Logger, request logging middleware    |
| `voltis/exceptions`| Framework exceptions public API      | `DomainException`, `AppException`, `ExceptionHandler` |
| `voltis/database`  | Framework database public API        | table(), the query builder, InferRow  |
| `voltis/config`    | Framework config public API          | `config()`, `env()` accessors         |
| `@modules/*`       | `./modules/*`                        | Importing from another module         |
| `@shared/*`        | `./shared/*`                         | Importing shared bases and app-wide contracts |
| `@config/*`        | `./config/*`                         | Importing config files                |
| `@bootstrap/*`     | `./bootstrap/*`                      | Importing bootstrap wiring            |
| `@app/*`           | `./`                                 | Root catch-all for anything else      |


Never use `@voltis/*` in userland — that alias is for internal framework code only.

---

## Naming conventions


| What                            | Convention                          | Example                                  |
| ------------------------------- | ----------------------------------- | ---------------------------------------- |
| Contracts (`Application/Contracts/`) | `Interface` suffix             | `CalendarEventRepositoryInterface`       |
| Tables                          | `<Name>Table.ts`, camelCase export  | `CalendarEventsTable.ts` → `calendarEvents` |
| Repositories                    | Named after what they persist       | `CalendarEventRepository`                |
| In-memory implementations       | `InMemory` prefix                   | `InMemoryCalendarEventReadModel`         |
| External API adapters           | `Adapter` suffix                    | `GoogleCalendarAdapter`                  |
| Internal services               | `Service` suffix                    | `CalendarSyncService`                    |
| Exporters                       | `Exporter` suffix                   | `IcsFileExporter`                        |
| Application Actions             | `Action` suffix                     | `CreateEventAction`                      |
| Application Queries             | `Query` suffix                      | `GetEventsQuery`                         |
| CLI Commands                    | `Command` suffix                    | `SyncCalendarCommand`                    |
| Jobs                            | `Job` suffix                        | `SyncCalendarJob`                        |
| Service providers               | `ServiceProvider` suffix            | `CalendarServiceProvider`                |
| Per-controller exception handler| `ControllerExceptionHandler` suffix | `CalendarControllerExceptionHandler`     |
| Global exception handler        | `ExceptionHandler` suffix           | `ValidationExceptionHandler`             |
| Module entry                    | `Module` suffix                     | `CalendarModule`                         |



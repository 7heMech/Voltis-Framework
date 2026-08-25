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
- The **Application layer** (commands, queries, handlers) orchestrates work.
- The **Domain layer** (entities, value objects, events) holds pure business logic with no knowledge of the database.
- The **Infrastructure layer** (repositories, services) handles persistence and external APIs.

The key rule is that **dependencies only ever point inward**:

```
Interface → Application → Domain
Infrastructure ↔ Domain  (via Repository bridge only)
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
│   └── ConsoleKernel.ts      Console-channel kernel (placeholder until the Console runtime module lands)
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
│   │   └── Jobs/
│   │       └── Job.ts        Base class for queued/background jobs
│   ├── Domain/
│   │   ├── Entity.ts         Base for all domain entities — has an id, equals()
│   │   ├── ValueObject.ts    Base for value objects — immutable, self-validating, no id
│   │   ├── AggregateRoot.ts  Extends Entity — cluster entry point, holds domain events
│   │   └── DomainEvent.ts    Base for domain events raised by aggregates
│   ├── Infrastructure/
│   │   └── Persistence/
│   │       └── Repository.ts App-level base repository (extends the voltis/database base once the ORM phase ships it)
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
│   │   ├── EventDate.ts      A valid Date wrapper — validates and encapsulates date logic
│   │   └── EventTitle.ts     A non-empty string wrapper — enforces title constraints
│   ├── Events/
│   │   └── CalendarEventCreated.ts   Raised when a new calendar event is created
│   └── Services/
│       └── CalendarEventConflictChecker.ts   Pure domain logic that doesn't belong on an entity
│
├── Application/              Orchestration layer. Coordinates domain and infrastructure.
│   ├── Commands/
│   │   └── CreateEvent/
│   │       ├── CreateEventCommand.ts   Data object carrying the intent to create an event
│   │       └── CreateEventHandler.ts  Executes the command: validates, creates, saves, dispatches events
│   ├── Queries/
│   │   └── GetEvents/
│   │       ├── GetEventsQuery.ts       Data object carrying read parameters
│   │       └── GetEventsHandler.ts    Reads from the repository, maps to DTOs
│   ├── Jobs/
│   │   └── SyncCalendarJob.ts         Queued background job for async calendar work
│   └── DTOs/
│       └── CalendarEventDTO.ts        Plain data transfer object — no behaviour, no domain rules
│
├── Infrastructure/           Database, external services, and persistence details.
│   ├── Persistence/
│   │   ├── Contracts/
│   │   │   └── CalendarEventRepositoryInterface.ts   Interface the Application layer depends on
│   │   ├── Models/
│   │   │   └── CalendarEventModel.ts   Flat DB row shape — maps 1:1 with the database table
│   │   ├── Migrations/
│   │   │   └── 001_create_calendar_events.ts         Database migration for this module
│   │   ├── Schema/
│   │   │   └── calendar_events.ts     Declarative table shape for type-safe query building
│   │   ├── CalendarEventRepository.ts         Real database implementation
│   │   └── InMemoryCalendarEventRepository.ts  In-memory implementation for testing
│   ├── Providers/
│   │   └── CalendarServiceProvider.ts  Composition root for the module's interface→concrete bindings
│   └── Services/
│       ├── Contracts/
│       │   └── CalendarSyncServiceInterface.ts  Interface for the sync service
│       ├── GoogleCalendarAdapter.ts    Adapts the Google Calendar API to our service interface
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

### Entity vs Model

These are two different things that serve different purposes.

An **Entity** lives in the Domain layer. It contains business rules and behaviour. It has an identity (`id`) and can raise domain events. It has no knowledge of the database.

A **Model** lives in Infrastructure. It is a flat, typed representation of a database row. It has no behaviour. The repository is the only place that knows about both — it uses `toDomain()` and `toModel()` to translate between them.

```
CalendarEvent (Domain/Entity)    — business rules, raises events
      ↕ translated by Repository
CalendarEventModel (Infrastructure/Model)  — flat DB row shape
```

### ValueObject

A value object wraps a single piece of data with validation and meaning. It is immutable and has no identity — two value objects with the same value are considered equal.

```typescript
// Without value objects — anything can be passed in
new CalendarEvent(id, "title", someDate);

// With value objects — invalid data is rejected at construction time
new CalendarEvent(id, new EventTitle("My Meeting"), new EventDate(new Date()));
```

### AggregateRoot

An AggregateRoot is an entity that acts as the entry point for a cluster of related objects. External code only ever holds a reference to the root. The root enforces invariants across everything it owns.

`CalendarEvent` is an aggregate root. If it had attendees or recurrence rules, external code would never manipulate those directly — it would always go through `CalendarEvent`.

### Application Command vs CLI Command

These are completely different things that share the word "command".

An **Application Command** (`Application/Commands/`) is a data object carrying an intent to change state. It is paired with a Handler that executes it. This is a CQRS pattern — it has nothing to do with the CLI.

A **CLI Command** (`Interface/Commands/`) is a command-line entrypoint, like an Artisan command in Laravel. It parses CLI input and delegates to Application handlers or Jobs.

```
CLI Command     →  invokes  →  Application Handler  →  uses  →  Domain
HTTP Controller →  invokes  →  Application Handler  →  uses  →  Domain
```

Both interfaces lead to the same Application layer.

### Domain events

When something significant happens in the domain, the aggregate records it as a domain event. The repository dispatches those events after saving.

```
CalendarEvent.create()         — raises CalendarEventCreated
repository.save(event)         — persists the entity
repository dispatches events   — CalendarEventCreated fires
listener reacts                — sends confirmation email, updates search index, etc.
```

Domain events decouple reactions from the action itself. The entity knows nothing about emails or search indexes.

### Repository pattern

All repositories follow a fixed inheritance chain:

```
voltis/database Repository           ←  findById, save, delete, all (from the framework)
        ↓
shared/Infrastructure/Persistence/Repository  ←  app-level extension point
        ↓
CalendarEventRepository              ←  declares table, implements toDomain + toModel
```

Concrete repositories never import from `voltis/database` directly. They always extend the shared app base. This gives you one place to add app-wide behaviour like soft deletes or multi-tenancy.

The in-memory repository (`InMemoryCalendarEventRepository`) implements the interface directly — it has no database infrastructure and stores `CalendarEvent` objects in a plain Map.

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
| `voltis/database`  | Framework database public API        | Repository base class, query builder  |
| `voltis/config`    | Framework config public API          | `config()`, `env()` accessors         |
| `@modules/*`       | `./modules/*`                        | Importing from another module         |
| `@shared/*`        | `./shared/*`                         | Importing shared domain primitives    |
| `@config/*`        | `./config/*`                         | Importing config files                |
| `@bootstrap/*`     | `./bootstrap/*`                      | Importing bootstrap wiring            |
| `@app/*`           | `./`                                 | Root catch-all for anything else      |


Never use `@voltis/*` in userland — that alias is for internal framework code only.

---

## Naming conventions


| What                            | Convention                          | Example                                  |
| ------------------------------- | ----------------------------------- | ---------------------------------------- |
| Domain interfaces               | `Interface` suffix                  | `CalendarEventRepositoryInterface`       |
| Models                          | `Model` suffix                      | `CalendarEventModel`                     |
| Repositories                    | Named after what they persist       | `CalendarEventRepository`                |
| In-memory repositories          | `InMemory` prefix                   | `InMemoryCalendarEventRepository`        |
| External API adapters           | `Adapter` suffix                    | `GoogleCalendarAdapter`                  |
| Internal services               | `Service` suffix                    | `CalendarSyncService`                    |
| Exporters                       | `Exporter` suffix                   | `IcsFileExporter`                        |
| Application Commands            | `Command` suffix                    | `CreateEventCommand`                     |
| Application Queries             | `Query` suffix                      | `GetEventsQuery`                         |
| CLI Commands                    | `Command` suffix                    | `SyncCalendarCommand`                    |
| Jobs                            | `Job` suffix                        | `SyncCalendarJob`                        |
| Service providers               | `ServiceProvider` suffix            | `CalendarServiceProvider`                |
| Per-controller exception handler| `ControllerExceptionHandler` suffix | `CalendarControllerExceptionHandler`     |
| Global exception handler        | `ExceptionHandler` suffix           | `ValidationExceptionHandler`             |
| Module entry                    | `Module` suffix                     | `CalendarModule`                         |



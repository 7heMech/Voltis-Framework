# Voltis Example App

This is the official Voltis example application. It serves two purposes:

1. **Framework showcase** — a production-style working app demonstrating real Voltis usage patterns and features.
2. **Development sandbox** — the primary environment for exercising and validating framework features during active development.

The structure follows Voltis's opinionated **MVC + DDD hybrid** architecture. This document explains that structure so you can understand how a Voltis application is organised and why.

---

## Running the app

```bash
bun voltis dev          # develop: the server, started again on each change, with Vite's development server beside it
bun voltis serve        # boot the app and start the HTTP server, with no restarts
bun voltis list         # every available console command
bun voltis calendar:sync --dry-run   # the showcase console command
bun voltis calendar:sync             # queues SyncCalendarJob
```

The example app's `.env.example` sets `QUEUE_CONNECTION=database`, so its jobs and its queued mail are stored for queue workers, as in production. Install the queue's tables once, and start a worker:

```bash
bun voltis queue:install-tables      # create the queue's tables, once
bun voltis queue:work                # one worker in the foreground
bun voltis queue:start --workers=3   # or several, in the background
bun voltis queue:stats               # what is waiting, running, failed and scheduled
```

With `QUEUE_CONNECTION=sync` instead, a job runs inside the request or command that queues it, and needs no worker.

`SyncCalendarJob` goes on a queue of its own, `calendar`, which a plain `queue:work` serves with every other queue, and also runs on a timetable from `CalendarModule`'s `schedule()` hook, which only a worker on the `database` connection runs. The queue is documented in [Jobs and Queues](../../packages/voltis-framework/docs/queue/index.md).

Mail goes through the `log` mailer, `MAIL_MAILER=log`, which writes each mail to the app's log, links included, and sends nothing. The mail history is on (`MAIL_HISTORY_ENABLED=true`), so create its table once:

```bash
bun voltis mail:install-table        # the table the record of each mail's outcome is kept in
```

To send real mail, set `MAIL_MAILER=smtp` and the mail server's `MAIL_*` lines in `.env`: most mail providers can be reached over SMTP. A queued mail is sent by a queue worker, which must be running. Mail is documented in [Mail](../../packages/voltis-framework/docs/mail/index.md).

The `Users` module's pages sign a person up, in and out. They need the session table and the users tables, so create them once:

```bash
bun voltis session:install-table     # the table sessions are kept in
bun voltis users:install             # auth's tables, then the starter kit's own columns of the users table
```

`users:install` is the module's own command (`modules/Users/Interface/Commands/InstallUsersCommand.ts`). It runs the framework's `auth:install-tables`, which creates the users table with the columns auth needs, and then adds the starter kit's own columns, `first_name` and `last_name`. That is the table's starting point: a column added after it, such as this app's `is_admin`, comes from a migration. Until both commands and the migrations below have run, the sign-in page shows what is left to do. With the `log` mailer, a verification code and every link the pages send are in the app's log. The framework's [authentication documentation](../../packages/voltis-framework/docs/auth/index.md) covers each part, and [the starter kit](../../packages/voltis-framework/docs/auth/starter-kit.md) the pages this module shares with a new app.

After those, the app's own tables, and the columns it adds to the users table, come from its migrations in `database/migrations/`: `0001_create_calendar_events.sql` creates the Calendar module's `calendar_events` table, and `0002_add_users_is_admin.sql` adds the users table's `is_admin` column. Run the ones that have not run yet, once now and again after pulling a new one:

```bash
bun voltis db:migrate
```

The folder's [README](./database/migrations/README.md) says how to write a migration, and the framework's [Migrations](../../packages/voltis-framework/docs/database/migrations.md) covers it in full.

An admin is a user whose `is_admin` column is true. No page makes one, so set it by hand in the database:

```sql
update users set is_admin = true where email = 'ada@example.com';
```

The package scripts are thin wrappers over the same entry points: `bun run dev` is `bun voltis dev`, `bun run build` is `bun voltis build --minify`, and `bun run start` runs that build, `dist/main.compiled.js`.

The server listens on port 80 (`APP_PORT`). Run in the dev container, it is reached from the host at the port compose publishes, `HTTP_PORT` (`http://127.0.0.1:8080` by default; see [Running in the container or on the host](#running-in-the-container-or-on-the-host)). Its pages:

- `GET /` — the front page, a server-rendered view
- `GET /calendar` and `GET /calendar/:id` — the calendar, a Vue application (see [The front end](#the-front-end))
- `GET /sign-in`, `/sign-up`, `/forgot-password`, `/verify-email` and `/profile` — signing up, in and out, verifying an email address, and the signed-in user's account, where they change their email address and password. `/reset-password` and `/set-password` are the pages the links in the reset and first-password emails open. All are pages of the Vue application
- `GET /sign-in/link` — signing in with an emailed link, with no password
- `GET /verified-only` — a page only a user with a verified email address can see
- `GET /profile/activity` — a stream that belongs to the signed-in user's session, and ends when they sign out
- `GET /admin/users` — the admin's page: the users, making an account for someone, replacing a user's email address, and signing in as a user
- `GET /subscribe` and `POST /subscribe` — a server-rendered form, which a failed validation redirects back to
- `GET /mail-demo` — the event reminder mail as it would be sent, with buttons that send it or queue it. Opening the page sends nothing. It answers only under `APP_ENV=development`

Test routes:

- `GET /health`
- `GET /calendar-facade-demo`
- `GET /data/calendar/events` and `GET /data/calendar/events/:id` — what the calendar's pages read
- `POST /action/calendar/events` and `DELETE /action/calendar/events/:id` — what they change
- `GET /api/calendar`
- `POST /api/calendar`
- `GET /api/calendar/:id`
- `GET /api/calendar/export`
- `POST /api/calendar/mail/reminder` and `POST /api/calendar/mail/reminder/queued` (send and queue the event reminder mail; development only, and what the build smoke posts to)
- `POST /api/calendar/sync/:provider` (queues `SyncCalendarJob`: `google` syncs, `outlook` is dropped, `unavailable` fails: a worker retries it, and under the `sync` driver the request answers 503)
- `DELETE /api/calendar/:id`
- `GET /database/repository`
- `GET /database/repository/teams/:team`
- `POST /database/repository`

The `/database/repository` routes are DatabaseDemo's tier-1 repository routes. `Calendar` registers further demo routes beside these (`/calendar-request-scope`, `/negotiated` and `/cookie-demo` among them), and the `Activity`, `DatabaseDemo`, `Links`, `Security`, `Streaming` and `Users` showcase modules register further routes of their own, each in its module's `Interface/Routes/` file.

---

## The architecture: MVC + DDD hybrid

Most JavaScript and PHP frameworks use MVC with Active Record — the model is both the database row and the business logic. This works for small apps but becomes hard to maintain as complexity grows.

Voltis takes a different approach: **MVC on the outside, DDD on the inside**.

- The **Interface layer** (controllers, routes, middleware) is the familiar MVC surface.
- The **Application layer** (actions, queries, handlers, and the contracts they depend on) orchestrates work.
- The **Domain layer** (entities, value objects, events) holds pure business logic with no knowledge of the database.
- The **Infrastructure layer** (repositories, services) handles persistence and external APIs.

The key rule is that **dependencies point inward**, toward the domain. Each arrow points from a layer to a layer it may import, and the dotted arrow is the tier-1 path:

```mermaid
flowchart LR
  Interface --> Application --> Domain
  Infrastructure -->|"implements Application's contracts"| Application
  Infrastructure -->|"maps rows to and from domain objects"| Domain
  Interface -.->|"the tier-1 path only: a table repository, or a table declaration"| Infrastructure
```

Domain never knows about HTTP or the database. You can test your business rules without starting a server or touching a database.

---

## The front end

The app has two kinds of page. The front page, the subscribe form and the streaming demo (`/streaming`) are **views**, rendered on the server; the streaming demo's view loads a script of its own, `modules/Streaming/resources/streaming-demo.ts`, built by Vite, with `assets()`. The calendar and the users' pages are a **Vue application**: their pages live in `modules/Calendar/resources/` and `modules/Users/resources/`, are built by Vite, and read and change data through `voltis/client`. `shared/resources/auth.ts` holds who is signed in, for every page.

```bash
bun voltis dev                # the server and Vite's development server; open the address it prints
bun voltis dev --vite-port=5183   # the same, with Vite on another port, for when 5173 is taken
bun voltis build --minify     # builds the front end into public/build/, then the server's bundle
bun run typecheck:server      # type-checks the server's code
bun run typecheck:resources   # type-checks the browser code and vite.config.ts
```

- **What `dev` does.** It restarts the server when a file under `modules/`, `shared/`, `config/`, `bootstrap/` or `public/` changes, and reloads the browser once the server is back. A change under a `resources/` folder is Vite's: the open page updates in place, and the server is left running.
- **What `dev` does not do.** It starts and restarts no queue worker: after a change to a job, restart workers by hand, with `bun voltis queue:restart`, or `Ctrl+C` and `bun voltis queue:work` again. Vite's keyboard shortcuts are off under it. One `dev` runs per directory, and not beside a server started with `serve` or `server:start`.
- **Each page has a route on both sides.** `modules/Calendar/Interface/Routes/calendar.pages.ts` holds the pages' addresses; the server's routes answer each with the shell (`shared/Interface/Views/AppShellView.ts`), and the Vue router shows the page. An address with no route gets the shell with a `404`, from the fallback route in `shared/Interface/Routes/site.routes.ts`.
- **The pages in the web group need the database.** The shell and the streaming demo write the session's CSRF token for their scripts to send, which stores the session, so `/calendar` and `/streaming` need the sessions table (`bun voltis session:install-table`).
- **The users' pages open with no database.** Their page routes are outside the web group, so the sign-in page can show what is left to set up. The shell they are answered with carries no CSRF token, so before its first request that needs one the client asks `GET /data/csrf-token` for it (its `csrfTokenPath` option, in `shared/resources/client.ts`).
- **A content security policy is on** (`config/http.ts`): scripts and styles load from the app's own address, and an inline one only from a tag that carries the response's nonce.

### Installing, on the host and in the container

The repository is mounted into the Linux dev container, so the host and the container share one `node_modules`. Vite ships a native package per platform, and an install fetches only its own platform's package. When the host runs another platform, such as macOS, install on both: `bun install` on the host, then `bun install` again inside the container, and both once more after a Vite upgrade. Without the Linux package, `vite build` in the container fails with "Cannot find native binding".

### Running in the container or on the host

The app runs either inside the dev container or directly on the host, and the browser reaches it at a different address each way:

- **In the container**, the server listens on port 80 and Vite's development server on 5173. Compose publishes them on the host as `HTTP_PORT` and `VITE_PORT` (8080 and 5173 by default), so the app is at `http://127.0.0.1:8080`. `vite.config.ts` sets `server.host` so the published port reaches Vite.
- **On the host**, the server is at its own `APP_PORT`. While the container runs, it holds the host's port 5173, so give Vite another one with `--vite-port`.

`APP_URL` must be the address the browser uses, since a redirect, the subscribe form's among them, is a full URL built on it; the links on a page are paths and work at any address. Set it in `.env` for the way you usually run the app. To run it the other way, give it that address in the environment, which wins over `.env`, for example:

```bash
APP_URL=http://127.0.0.1:80 bun voltis dev --vite-port=5183
```

---

## Top-level structure

```tree
apps/example-app/
  main.ts                  ← Entry point — thin, just boots and runs the app
  env.schema.ts            ← Typed env variables, validated and coerced at boot
  vite.config.ts           ← The front end's build: the voltis() plugin, naming the entry a view loads
  tsconfig.json            ← The compiler options and @ aliases; it names the two type-checks below, for editors
  tsconfig.server.json     ← The server's type-check, which leaves the browser code out
  tsconfig.resources.json  ← The front end's own type-check

  bootstrap/
    App.ts                 ← Constructs the App and wires the per-channel kernels
    HttpKernel.ts          ← HTTP-channel kernel: global middleware + exception handler mappings
    JobKernel.ts           ← Job-channel kernel: exception handler mappings for jobs
    ConsoleKernel.ts       ← Console-channel kernel: explicit commands, exception handler mappings + aliases

  config/
    app.ts                 ← App name, environment, debug flag, host, port, URL, shutdown windows, timezone, locale, keys
    auth.ts                ← Auth: the pages a visitor is sent to, how long links and codes last, and how auth mail is sent
    console.ts             ← Console output: colour, interactive prompts, the banner
    cors.ts                ← CORS rules consumed directly by the framework's HTTP runtime
    database.ts            ← Database connections, pooling, TLS, boot check, logging, transactions, annotations, streaming and ORM settings
    datetime.ts            ← ISO output precision and the first day of the week
    encryption.ts          ← The encryption algorithm and its drivers (the keys come from app.ts)
    hashing.ts             ← Password hashing algorithms and their parameters
    http.ts                ← Body size, trusted proxies and hosts, cookies, bracket expansion, streaming and security headers
    logging.ts             ← Logging channels, formatters, and levels
    mail.ts                ← The mailers, who mail is from, and the defaults a queued mail gets
    pagination.ts          ← Pagination settings, cursor protection among them
    queue.ts               ← Queue connections, and the defaults a job gets
    server.ts              ← A placeholder: nothing reads it yet
    session.ts             ← Sessions: the store, the timeouts and the cookie
    validation.ts          ← Validation pipeline limits

  shared/                  ← Cross-module primitives. Only things used by multiple modules live here.
    SharedModule.ts        ← Entry point for the shared module — auto-discovered alongside feature modules
    Application/
      Events/
        ApplicationEvent.ts ← Base for application events — what other modules may listen to
        Publisher.ts       ← Base for publishers — declares what a module makes public
      Handlers/
        Handler.ts         ← Base for handlers — carries out one action or answers one query
      Jobs/
        Job.ts             ← Base class for queued/background jobs
      Listeners/
        Listener.ts        ← Base for listeners — reacts to one kind of event
        Subscriber.ts      ← Base for subscribers — handles several events
      Mail/
        MailMessage.ts     ← Base for mail classes — one kind of email the app sends
        Views/
          Layouts/
            MailLayout.ts  ← The frame every email is shown in, with the logo carried inside it
          Components/
            MailButton.ts  ← A link drawn as a button, its colour checked by styles()
      Services/
        Service.ts         ← Base for application services — coordination that is neither a domain rule nor an adapter
    Domain/
      Entity.ts            ← Base for entities that are not aggregate roots — has an id, equals()
      ValueObject.ts       ← Base for value objects — immutable, self-validating, no id
      AggregateRoot.ts     ← Base for aggregate roots — extends voltis/domain's AggregateRoot directly, not the shared Entity; holds domain events
      DomainEvent.ts       ← Base for domain events raised by aggregates
    Infrastructure/
      Persistence/
        AggregateRepository.ts ← App-level base for repositories that map rows to aggregate roots (toDomain / toRow)
        TableRepository.ts ← App-level base for repositories that hand back a table's rows as tracked objects
        Schema/            ← Shared table() declarations, scanned by schema:validate like a module's
    Interface/
      Commands/
        ConsoleCommand.ts  ← Base class for CLI commands
        DemoConsoleCommand.ts ← Showcase for the console output components (bun voltis demo:console)
      Controllers/
        AppShellController.ts ← Returns the Vue application's shell, with 200 or with 404
        SiteController.ts  ← The front page
      Middleware/          ← App-wide middleware shared across modules (none yet)
      Routes/
        site.routes.ts     ← The front page, and the fallback route
      Session/
        NoticeSession.ts   ← The notice a redirect flashes for the next page
      Views/
        AppShellView.ts    ← The one HTML page the Vue application starts in
        HomeView.ts        ← The front page
        Layouts/SiteLayout.ts ← The frame every server-rendered page is shown in
        Errors/            ← The app's own 404 and 500 pages, mapped in bootstrap/HttpKernel.ts
      Exceptions/          ← Global userland exception handlers (declared on HttpKernel)
        ValidationExceptionHandler.ts
        AuditExceptionHandler.ts
    resources/             ← Browser code the modules share
      main.ts              ← The front end's entry, which vite.config.ts lists and the shell loads
      App.vue              ← The root component
      router.ts            ← The Vue router, gathering each module's pages
      client.ts            ← The client every page calls the app through
      app.css              ← The few styles every page shares
      pages/NotFound.vue   ← The page a 404 shows

  public/                  ← Files served as they are: favicon.ico, robots.txt, and the front-end build under build/

  storage/
    logs/                  ← Log files written by the framework's logging module

  modules/                 ← Where your application lives. Each module is self-contained.
    Activity/              ← Events: listener classes, a subscriber, a closure and a queued listener, serving what they recorded at /activity
    Calendar/              ← Example module — see detailed breakdown below
    DatabaseDemo/          ← The database surface: SQL, transactions, the query builder, and a tier-1 repository
    Links/                 ← URL generation, signed URLs and redirects
    Security/              ← The default security response headers
    Streaming/             ← Streamed responses and server-sent events
    Users/                 ← The app's users: the users table, the emails auth sends, Auth.configure(), and the account routes
```

`bootstrap/App.ts` only constructs the `App` and supplies the per-channel kernels. CORS lives in `config/cors.ts` and is read directly by the framework. Routes are not wired here — each module registers its own routes from its `boot()` hook, and the framework auto-discovers modules at startup.

---

## The module structure

Every feature of your application lives inside a module. A module is a self-contained vertical slice of the system. It has its own domain, application logic, infrastructure, and interface.

The Calendar module is the working example in this app:

```tree
modules/Calendar/
  CalendarModule.ts                      ← Module entry point. Voltis auto-discovers this file at boot.
                                           register() — registers CalendarServiceProvider, which binds the contracts,
                                                        and gives two concretes a lifetime: a singleton and a request-scoped service
                                           events()   — wires the module's listener, and publishes its domain event to other modules
                                           boot()     — runs after all modules register, safe to resolve services

  config/
    calendar.ts                          ← Module-level config defaults, merged with global config

  Domain/                                ← Pure business logic. No imports from Infrastructure.
    Entities/
      CalendarEvent.ts                   ← The aggregate root. Owns business rules and raises domain events.
    ValueObjects/
      EventDate.ts                       ← The event's date and time on the calendar, a LocalDateTime
      EventTitle.ts                      ← A non-empty string wrapper — enforces title constraints
    Events/
      CalendarEventCreated.ts            ← Raised when a new calendar event is created
    Exceptions/
      InvalidEventTitleException.ts      ← A domain exception: the title broke its rule
    Services/
      CalendarEventConflictChecker.ts    ← Pure domain logic that doesn't belong on an entity

  Application/                           ← Orchestration layer. Coordinates the domain, through contracts Infrastructure implements.
    Actions/
      CreateEvent/
        CreateEventAction.ts             ← Data object carrying the intent to create an event
        CreateEventHandler.ts            ← Carries out the action: creates the event, stages it, commits
    Queries/
      GetEvents/
        GetEventsQuery.ts                ← Data object carrying read parameters
        GetEventsHandler.ts              ← Reads events as DTOs from the read model
    Contracts/
      CalendarEventReadModelInterface.ts ← The read side the query depends on
      CalendarEventRepositoryInterface.ts ← The repository contract the action depends on
      CalendarSyncServiceInterface.ts    ← The sync service the job depends on
    Events/
      CalendarEventCreatedEvent.ts       ← The application event other modules listen to, built from the domain event by from()
      CalendarPublisher.ts               ← Declares every domain event the module makes public, and as what
      CalendarSyncedEvent.ts             ← Dispatched by SyncCalendarJob; the Activity module records it through a queued listener
    Exceptions/
      CalendarProviderUnavailableException.ts ← A provider that could not be reached: the job is retried
      UnsupportedCalendarProviderException.ts ← A provider the app has no adapter for: the job is dropped
    Jobs/
      SyncCalendarJob.ts                 ← Syncs a provider's calendar in the background: injection, retries and a failed() hook
      Exceptions/
        UnsupportedCalendarProviderJobExceptionHandler.ts ← Drops the job; mapped in bootstrap/JobKernel.ts
    Listeners/
      LogCalendarEventCreated.ts         ← Reacts to the module's own domain event once its commit stands
    Mail/
      EventReminderMail.ts               ← A mail class: subject, both bodies, an attached invite, and an injected service
      Views/
        EventReminderMailView.ts         ← Its HTML body, built on the app's mail layout and button
    Services/
      CalendarVisit.ts                   ← An application service: one visit token per request, behind the Visit facade
      ReminderLeadTime.ts                ← Says how soon an event starts; the reminder mail takes it through its constructor
    DTOs/
      CalendarEventDTO.ts                ← Plain data transfer object — no behaviour, no domain rules

  Infrastructure/                        ← Database, external services, and persistence details.
    Persistence/
      Schema/
        CalendarEventsTable.ts           ← table() declaration — the row type is InferRow<typeof calendarEvents>
      CalendarEventRepository.ts         ← The tier-2 repository: maps each row to a CalendarEvent and back
      InMemoryCalendarEventReadModel.ts  ← The read model, in memory: two fixed events, so the build smoke needs no database
    Providers/
      CalendarServiceProvider.ts         ← Composition root: binds each Application contract to the class that implements it
    Services/
      GoogleCalendarAdapter.ts           ← Implements CalendarSyncServiceInterface; a demo that calls no API and treats 'unavailable' as down
      IcsFileExporter.ts                 ← Exports calendar data as ICS files

  Interface/                             ← HTTP and CLI surface — the MVC part of the hybrid.
    Controllers/
      CalendarController.ts              ← Handles HTTP requests, delegates to Application layer
      SubscriptionController.ts          ← The subscribe form: its page, and the route it posts to
      MailDemoController.ts              ← The mail demo: previews the reminder, and sends or queues it on a button
      Exceptions/
        CalendarControllerExceptionHandler.ts ← Per-controller exception handler
    Commands/
      SyncCalendarCommand.ts             ← CLI command that queues SyncCalendarJob
    Facades/
      Calendar.ts                        ← A singleton facade over GetEventsHandler
      Visit.ts                           ← A request-scoped facade over CalendarVisit
    Middleware/                          ← Module-level middleware, aliases, and groups for calendar routes
      CalendarAuthMiddleware.ts
      CalendarAdminMiddleware.ts
      CalendarPremiumMiddleware.ts
      CalendarThrottleMiddleware.ts
      CalendarMiddlewareAliases.ts
      CalendarMiddlewareGroups.ts
    Routes/
      calendar.routes.ts                 ← Web routes for this module: its pages, and the /data and /action routes they call
      calendar.pages.ts                  ← The addresses of its pages, read by the server's routes and by the Vue router
      calendar-api.routes.ts             ← API routes for this module
    Requests/
      CreateEventRequest.ts              ← Validates and parses incoming HTTP request data
      CreateEventInput.ts                ← What the browser sends to create an event: a plain type, checked against the request with InputMatchesRequest
      SubscribeRequest.ts                ← Validates the subscribe form
      SendDemoMailRequest.ts             ← Validates the mail demo's form: the address to send to
    Resources/
      CalendarEventResource.ts           ← Shapes the API response — controls what gets exposed
      CalendarEventJson.ts               ← The JSON it sends, as plain types the Vue pages read
    Views/
      SubscribeView.ts                   ← The subscribe form, rendered on the server
      MailDemoView.ts                    ← The mail demo's page: the mail's details, its HTML body in a frame, and the form

  resources/                             ← The module's browser code, built by Vite. Nothing here runs on the server.
    routes.ts                            ← Its pages, for the Vue router
    pages/
      CalendarIndex.vue                  ← The events, and a form that creates one
      CalendarEvent.vue                  ← One event
```

---

## Core concepts explained

### Entity, row and model

Three words that are easy to blur.

An **Entity** lives in the Domain layer. It contains business rules and behaviour, has an identity (`id`), and knows nothing about the database. An aggregate root — the one entity that code outside its aggregate holds a reference to — also records domain events.

A **row** is a table's persistence shape as its `table()` declaration infers it — `InferRow<typeof calendarEvents>` — never a hand-written class. An aggregate repository is the only place that knows both: it uses `toDomain()` and `toRow()` to translate between them. A table repository hands the row back as it is, with no entity at all.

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

A **CLI Command** (`Interface/Commands/`) is a command-line entrypoint. It parses CLI input and delegates to Application handlers or Jobs.

```
CLI Command     →  invokes  →  Application Handler  →  uses  →  Domain
HTTP Controller →  invokes  →  Application Handler  →  uses  →  Domain
```

Both interfaces lead to the same Application layer.

### Domain events

When something significant happens in the domain, the aggregate records it as a domain event. The commit that writes the aggregate releases its events to their listeners once its writes stand.

```
CalendarEvent.create()         — records CalendarEventCreated on the event
repository.stage(event)        — stages the event for the handler's commit
this.commit()                  — writes it: one INSERT, then releases CalendarEventCreated
LogCalendarEventCreated        — the module's own listener reacts
CalendarPublisher              — publishes it as CalendarEventCreatedEvent, which the Activity module's ActivityAuditor records
```

Domain events decouple reactions from the action itself. The entity knows nothing about logs or other modules. A domain event stays inside its module: other modules listen to the application event it is published as. A table repository's row records no domain events, so `DemoUserController.store()` declares one on its commit instead — `this.commit({ events: () => [new DemoUserCreatedEvent(...)] })` — and `POST /activity/ping` shows `this.dispatch()` reaching two listener classes, a subscriber and a closure. `GET /activity` lists what they recorded.

### Repository pattern

All repositories follow a fixed inheritance chain, in one of two tiers:

```
voltis/database AggregateRepository / TableRepository   ←  finders and staging
        ↓
shared/Infrastructure/Persistence/AggregateRepository / TableRepository   ←  the app's own bases
        ↓
CalendarEventRepository   ←  an AggregateRepository over calendarEvents, mapping rows to CalendarEvent roots: toDomain + toRow
```

A `TableRepository` hands back a table's rows as tracked objects in the declared shape; an `AggregateRepository` maps each row to a domain aggregate root and back. A repository finds and stages; the commit methods on the bases that run application work (`Service`, `Handler`, `Controller`, `Middleware`, `Command`) write what was staged. Concrete repositories never extend a `voltis/database` class directly — they extend the shared app base, which gives you one place for behaviour every repository in the app shares. `bun voltis create:repository <Name> -m <Module> --table=<table>` scaffolds a table repository, and `--aggregate` an aggregate one.

Aggregates always belong to a module: the shared tree holds the bases they extend, never a root of its own. An aggregate several modules need gets a module of its own, and the others refer to it by id — see [Module structure — aggregates belong to a module](../../packages/voltis-framework/docs/architecture/module-structure.md#aggregates-belong-to-a-module).

Calendar's handlers depend on contracts in its `Application/Contracts/`, which Infrastructure implements and `CalendarServiceProvider` binds — see [Module structure — contracts belong to the Application layer](../../packages/voltis-framework/docs/architecture/module-structure.md#contracts-belong-to-the-application-layer) and [where contracts are bound](../../packages/voltis-framework/docs/architecture/module-structure.md#where-contracts-are-bound). Calendar reads through a separate contract, `CalendarEventReadModelInterface`, bound to `InMemoryCalendarEventReadModel`: two fixed events, so the e2e build smoke drives the module with no database. Its writes go through the real `CalendarEventRepository`. The DatabaseDemo module shows the other tier live: `DemoUserRepository`, a `TableRepository` with each user's team as a `belongsTo()` relation, injected straight into `DemoUserController` with no interface between. The framework's [ORM documentation](../../packages/voltis-framework/docs/database/orm/index.md) covers both tiers, relations and the unit of work in full.

### Declaring tables

Tables are declared with `table()` under `Infrastructure/Persistence/Schema/`, one `<Name>Table.ts` per table exporting a camelCase reference (`CalendarEventsTable.ts` exports `calendarEvents`). That directory is the one `bun voltis schema:validate` scans, checking every declaration against the others — a table declared twice, a foreign key pointing at columns that are not a key, an enum type with two value lists. `bun voltis create:table <name> -m <Module>` scaffolds a file there (`--shared` for the shared tree, `--uuid` for a uuid key). An inline `table()` anywhere else is legal and typed but invisible to the scan — keep it for ad hoc use. Nothing emits DDL yet: the Postgres tables are kept in step with the declarations by hand until migrations ship. The framework's [Schema documentation](../../packages/voltis-framework/docs/database/schema/index.md) covers declarations, keys and relations, schema files and `schema:validate` in full.

---

## Import aliases

Path aliases keep imports clean and prevent fragile deep relative paths like `../../../shared/Domain/Entity`.


| Alias              | Points to                            | When to use                           |
| ------------------ | ------------------------------------ | ------------------------------------- |
| `voltis/http`      | Framework HTTP public API            | HTTP kernel, requests, responses, `Resource` |
| `voltis/system`    | Framework system public API          | `App` and system utilities            |
| `voltis/console`   | Framework console public API         | `ConsoleKernelDefinition` and console types |
| `voltis/job`       | Framework job public API             | `JobKernelDefinition`, `JobOutcome`, `Backoff`, `JobExceptionHandler` and job types |
| `voltis/queue`     | Framework queue public API           | `Queue`, `queue()`, `QueueManager`, and the queue's config types |
| `voltis/session`   | Framework session public API         | `SessionSchema`, `SessionManager`, and the session's config types |
| `voltis/mail`      | Framework mail public API            | `Mail`, `MailManager`, `MailMessage`, `MailView`, `text`, `MailAttachment`, the mail events, and the mail config types |
| `voltis/logging`   | Framework logging public API         | Logger, request logging middleware    |
| `voltis/exceptions`| Framework exceptions public API      | `DomainException`, `AppException`, `ExceptionHandler` |
| `voltis/database`  | Framework database public API        | `db()`, `table()`, the query builder, `InferRow`, the repository bases the shared ones extend |
| `voltis/domain`    | Framework domain public API          | `Entity`, `AggregateRoot`, `ValueObject`, `DomainEvent`, `Identity` |
| `voltis/application` | Framework application-layer public API | `Service`, `Handler`, `AggregateRepositoryContract` |
| `voltis/config`    | Framework config public API          | `config()`, `env()` accessors         |
| `voltis/container` | Framework container public API       | `ServiceContainer` types in module hooks, `GlobalServiceSlot` / `RequestScopedServiceSlot` / `Lifetime` for facades |
| `voltis/datetime`  | Framework date and time public API   | `LocalDateTime`, `Instant`, `Clock`, `Duration` and the other temporal types |
| `@modules/*`       | `./modules/*`                        | Importing from another module         |
| `@shared/*`        | `./shared/*`                         | Importing shared bases and app-wide contracts |
| `@config/*`        | `./config/*`                         | Importing config files                |
| `@bootstrap/*`     | `./bootstrap/*`                      | Importing bootstrap wiring            |
| `@app/*`           | `./`                                 | Root catch-all for anything else      |


The `voltis/*` rows are the entries an app reaches for most. The framework's [`package.json`](../../packages/voltis-framework/package.json) `exports` map lists every one, `voltis/hashing`, `voltis/validation` and `voltis/utilities` among them.

`#voltis/*` is the framework's own, for its internal files: an app cannot import through it.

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
| Mail classes                    | `Mail` suffix                       | `EventReminderMail`                      |
| Mail views                      | `MailView` suffix                   | `EventReminderMailView`                  |
| Service providers               | `ServiceProvider` suffix            | `CalendarServiceProvider`                |
| Per-controller exception handler| `ControllerExceptionHandler` suffix | `CalendarControllerExceptionHandler`     |
| Global exception handler        | `ExceptionHandler` suffix           | `ValidationExceptionHandler`             |
| Module entry                    | `Module` suffix                     | `CalendarModule`                         |



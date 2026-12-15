# Voltis Userland App Structure

Voltis apps follow a modular MVC+DDD hybrid structure. The app is organised into self-contained modules under `modules/`, with shared domain primitives under `shared/`. The canonical skeleton lives in `packages/create-voltis/template/` and is also expressed in `apps/example-app/`.

The ideas behind the structure are written out in `packages/voltis-framework/docs/architecture/ddd-and-mvc.md`: what MVC's model, view and controller are in Voltis, the domain-driven design building blocks and where each lives, a module as roughly a bounded context, when a module needs no domain layer, and a table of where each kind of code goes. Read it when a question is about why code belongs in a layer, and keep it in step with this file when the structure changes.

**The structure is written out in full, and kept complete and in step in every place it is written.** The trees in this file, and the main trees in the docs (the app's top level, `shared/` and a module on `docs/getting-started/project-structure.md`, and a module with its files on `docs/architecture/module-structure.md`), list every folder the framework gives a place, the optional ones included and marked as optional. They are the reference for everything an app can hold and where each piece goes, so detail is never trimmed from any of them. A change that adds, moves, renames or removes a folder or a kind of file, such as a framework feature with a home in an app, a new shared base or a new generator target, updates this file and every docs tree that shows it in the same change. A folder that one of them lists and another does not is a gap to fix.

## Top-level structure

```
main.ts               ← thin entry point only
bootstrap/
  App.ts              ← creates the App and wires the per-channel kernels
  HttpKernel.ts       ← HTTP-channel kernel: global middleware, exception handler mappings + error views
  JobKernel.ts        ← Job-channel kernel: exception handler mappings
  ConsoleKernel.ts    ← Console-channel kernel: explicit commands, exception handler mappings + aliases
config/
  app.ts
  auth.ts
  console.ts
  cors.ts
  database.ts
  datetime.ts
  encryption.ts
  hashing.ts
  http.ts
  logging.ts
  mail.ts
  pagination.ts
  queue.ts
  session.ts
  validation.ts
database/
  migrations/         ← the app's migrations, plain SQL files db:migrate runs: the basic support the MVP ships, replaced when full migrations land
env.schema.ts         ← typed env declarations, validated at boot
vite.config.ts        ← the front end's build (optional): the voltis() plugin, naming the entries a view loads
tsconfig.json         ← the compiler options and the @ aliases (which Bun reads), checking no files itself: it names the two type-checks below, so an editor gives each file the settings of the one that holds it
tsconfig.server.json  ← the server's type-check, which leaves the browser code out
tsconfig.resources.json ← the front end's own type-check (optional; an app without one drops its line from tsconfig.json)
shared/
  Application/
    Contracts/        ← thin app-wide contracts several modules depend on, such as a shipping-rate calculator wrapping a carrier's API (optional; a capability with rules of its own gets a module instead)
    Events/
      ApplicationEvent.ts ← shared base class for application events (voltis/application's ApplicationEvent)
      Publisher.ts        ← shared base class for publishers (voltis/application's Publisher)
    Handlers/
      Handler.ts      ← shared base class for handlers (voltis/application's Handler)
    Jobs/
      Job.ts          ← shared base class for queued/background jobs
    Listeners/
      Listener.ts     ← shared base class for listeners (voltis/application's Listener)
      Subscriber.ts   ← shared base class for subscribers (voltis/application's Subscriber)
    Mail/
      MailMessage.ts  ← shared base class for mail classes (voltis/mail's MailMessage)
      Views/          ← mail layouts and components several modules' mail views use (optional): Layouts/, Components/
    Services/
      Service.ts      ← shared base class for application services (voltis/application's Service)
  Domain/             ← the bases only: Entity, ValueObject, AggregateRoot, DomainEvent (no concrete roots — aggregates belong to a module)
  Infrastructure/
    Persistence/
      AggregateRepository.ts ← app-level base for repositories that map rows to aggregate roots (toDomain / toRow)
      TableRepository.ts     ← app-level base for repositories that hand back a table's rows as tracked objects
      Schema/         ← table() declarations no single module owns (create:table --shared), scanned by schema:validate
    Services/         ← implementations of the app-wide contracts (optional)
    Validation/
      Rules/          ← custom validation rules several modules use (optional), one <Name>Rule.ts per rule
  Interface/
    Commands/
      ConsoleCommand.ts ← shared base class for CLI commands
    Middleware/         ← app-wide middleware of the app's own, shared across modules (optional)
    Facades/            ← app-wide slot-backed static facades (optional, create:facade --shared)
    Session/            ← session schemas several modules read (optional; a module's own lives in its Interface/Session/)
    Views/              ← views several modules render (optional): layouts in Layouts/, error views in Errors/, and AppShellView, the Vue application's shell
    Controllers/        ← controllers no one module owns (optional), such as AppShellController, which returns the shell
    Routes/             ← routes no one module owns (optional), such as the fallback route and the route the browser's client asks for a CSRF token (csrf.routes.ts)
    Exceptions/         ← global userland exception handlers (optional)
      <Name>ExceptionHandler.ts
  resources/          ← browser code the modules share (optional): the entry (main.ts), App.vue, the Vue router, the client, who is signed in (auth.ts), what happens to an error no code caught (UncaughtErrors.ts: a banner, and a page whose code a new deploy removed loaded afresh), a not-found page, components several modules' pages use (components/)
  SharedModule.ts     ← entry point for the shared module (auto-discovered alongside feature modules); its register() binds the app-wide contracts, and its schedule() declares the scheduled jobs no one module owns
modules/
  <ModuleName>/       ← self-contained module (see module structure below)
public/               ← files served as they are, at their path under this folder (optional): images, fonts, robots.txt, the front-end build under build/
storage/
  logs/               ← log files written by the framework's logging module
package.json          ← the app's dependencies; engines.bun holds the Bun range the framework supports, and @types/bun is pinned to the Bun version (an app has no .bun-version: that file is the framework repository's)
.env.example          ← the environment variables env.schema.ts declares, with example values
.gitignore            ← ignores node_modules/, .env, storage/'s contents, dist/ and public/build/
README.md
AGENTS.md             ← for AI agents: the app's own notes, and a pointer to the guidance voltis ships in node_modules/voltis/agents/
CLAUDE.md             ← Claude Code's entry: imports AGENTS.md and node_modules/voltis/agents/README.md
```

`public/` is the one folder whose files a browser can request: the framework serves a file there at its path under the folder (`public/img/logo.png` at `/img/logo.png`), ahead of routing, and nothing under `modules/`, `shared/`, `config/` or any other folder is reachable by URL. A file or folder whose name starts with a dot is never served, apart from a `.well-known` folder directly inside `public/`, and neither is a symbolic link. It is read from disk, so a deploy of a built app ships `public/` beside `dist/`.

`bootstrap/App.ts` only constructs the `App` instance and supplies the per-channel kernels. CORS configuration lives in `config/cors.ts` and is read by the framework directly. Routes are not wired here — each module registers its own routes from its `boot()` hook, and the framework auto-discovers modules at startup.

## Module structure

Example structure using a calendar system as a talking point:

```
modules/Calendar/
  CalendarModule.ts             ← module entry point (auto-discovered by Voltis)
  config/calendar.ts             ← module config defaults
  Domain/
    Entities/                    ← AggregateRoot or Entity subclasses, business rules only
    ValueObjects/                ← immutable typed wrappers with validation
    Events/                      ← domain events raised by aggregates
    Exceptions/                  ← domain exceptions extending DomainException from voltis/exceptions — no voltis/http import
    Services/                    ← pure domain services when logic does not belong on an entity or value object
  Application/
    Actions/<Name>/
      <Name>Action.ts          ← an intent to change state
      <Name>Handler.ts         ← carries it out: stages through repository contracts, then this.commit()
    Queries/<Name>/
      <Name>Query.ts           ← application read/query object
      <Name>Handler.ts         ← answers it, as DTOs, typically from a read-model contract
    Contracts/                   ← the interfaces the layer depends on — repository, read-model and service contracts — implemented in Infrastructure
    Events/                      ← application events (<Name>Event), what other modules listen to, and the module's publisher (<Module>Publisher)
    Exceptions/                  ← application exceptions extending AppException from voltis/exceptions — no voltis/http import
    Jobs/
      <Name>Job.ts             ← queued/background application work
      Exceptions/<Name>JobExceptionHandler.ts ← a job's exception handlers, here because a job in Application/ cannot import Interface/
    Listeners/                   ← listeners and subscribers, wired in the module's events() hook
    Mail/
      <Name>Mail.ts            ← a mail class: one kind of email the module sends, extending the shared MailMessage
      Views/
        <Name>MailView.ts      ← its HTML body, extending voltis/mail's MailView, with the module's own Layouts/ and Components/ beside it
    Services/
      <Name>.ts                ← application services: per-request/invocation state holders and cross-handler coordination — not domain rules, not infrastructure adapters
    DTOs/                        ← readonly interfaces or types, with no framework base class
  Infrastructure/
    Persistence/
      Schema/                    ← table() declarations, one <Name>Table.ts per table (create:table) — THE place tables are declared
      <Name>Repository.ts        ← a table or aggregate repository over a Schema/ declaration (create:repository scaffolds either, --aggregate for the second)
      <Name>ReadModel.ts         ← implements a read-model contract from Application/Contracts/, returning DTOs
      InMemory<Name>Repository.ts  ← an in-memory implementation of a contract, for a handler's unit test
    Services/
      <Name>Adapter.ts
      <Name>Service.ts
      <Name>Exporter.ts
      <Name>Client.ts
      etc.
    Validation/
      Rules/
        <Name>Rule.ts            ← a custom validation rule, often over a service of this layer such as an address lookup (optional)
    Providers/
      <Name>ServiceProvider.ts   ← composition root: binds each Application contract to the Infrastructure class that implements it
  Interface/
    Commands/                  ← CLI commands for this module
    Controllers/
      Exceptions/                ← per-controller exception handlers (optional)
        <Name>ControllerExceptionHandler.ts
    Exceptions/                  ← module-scoped global exception handlers (optional)
      <Name>ExceptionHandler.ts
    Facades/                     ← slot-backed static facades over the module's services, singleton or request-scoped (create:facade)
    Session/                     ← the module's session schema: the values it keeps in the session, declared with SessionSchema.define()
    Middleware/
    Routes/                      ← one or more *.routes.ts files, and <name>.pages.ts, the addresses of the module's pages
    Requests/                    ← request validation classes, and beside one a plain type of what the browser sends (<Name>Input.ts)
    Resources/                   ← HTTP/API response transformers (not frontend assets; create:resource), and beside one a plain type of the JSON it sends (<Name>Json.ts)
    Views/                       ← server-rendered pages and their components, one <Name>View.ts per view, with Components/, Layouts/ and Errors/
  resources/                     ← the module's browser code (optional): routes.ts for the Vue router, pages/, components, assets
```

`resources/` and `Interface/Resources/` are different things. `resources/`, lowercase and at the module's root (and `shared/resources/`), holds code that runs in a browser: Vue pages and components, written in TypeScript, built by Vite. `Interface/Resources/` holds server classes that shape JSON responses. Nothing under a `resources/` folder is scanned for injectable classes, bundled into the server, or reachable by URL.

**Browser code imports server files only when those files import nothing from `voltis/*`.** A file the front end imports is bundled for the browser, and the framework is server code. Both sides enforce it: the `voltis()` Vite plugin fails the build, and the module in the development server, on an import of server code it bundles for a page (a `voltis/*` path but `voltis/client`, `#voltis/*`, `bun`, `node:`, and any file of the app's configuration, environment or start-up, `config/`, a module's `config/`, `env.schema.ts`, `.env`, `bootstrap/` and `main.ts`, however the import is written), naming the file, and the front-end type-check fails on one written `import type`, which Vite never sees, through the `voltis` and `voltis/*` paths in `tsconfig.resources.json`. Two kinds of file are written to be shared this way, each holding plain values or types and no imports: a page-path file (`Interface/Routes/calendar.pages.ts`, exporting `calendarPages` with each page's address, which the server's routes and the Vue router both read, so an address is written once), and a plain type file beside a resource or a request (`CalendarEventJson.ts`, `CreateEventInput.ts`), which the server builds or validates against and the page reads. A request's input type can be checked against the request at compile time with one opt-in line under it, `InputMatchesRequest` from `voltis/validation`. The one framework import browser code makes is `voltis/client`.

**A Vue page has a route on both sides.** The module's `resources/routes.ts` lists its pages for the Vue router, and its `Interface/Routes/` gives each page's address a server route that answers with the shell (`AppShellController.show`), so the address answers `200` when opened directly. The fallback route answers every other page address with the shell and a `404`. What a page reads lives under `/data` and what it changes under `/action` (`/data/calendar/events`, `/action/calendar/events`): JSON routes the page calls through `voltis/client`, kept apart from the pages' own addresses so no address has to answer both a page and JSON.

## Dependency direction

Dependencies point inward, toward the domain. The exception is the tier-1 path, where Interface code works on tables directly: a controller injects its table repository, and a route, controller or command that uses the query builder, or a resource typed by a table's row, imports that table's declaration:

```
Interface → Application → Domain
Infrastructure → Application, Domain   (implements Application's contracts; maps rows to and from domain objects)
Interface → Infrastructure             (the tier-1 path only: a table repository, or a Schema/ table declaration)
```

| Layer | Holds | Typical Voltis imports | Never imports |
|---|---|---|---|
| `Domain/` | Entities, aggregates, value objects, domain events, domain exceptions, domain services | `voltis/domain`, `voltis/exceptions` (`DomainException`), `voltis/datetime` | `voltis/database`, `voltis/http`, `voltis/application`, `voltis/session`, `voltis/mail`, `voltis/view`, `voltis/auth`, Application, Infrastructure |
| `Application/` | Action and query handlers, application services, contracts, DTOs, app exceptions, jobs, application events, listeners, subscribers, publishers, mail classes and mail views | `voltis/application`, `voltis/exceptions` (`AppException`), `voltis/datetime`, `voltis/events` (`EventDispatcher`, when injected), `voltis/job` (`Backoff`, `LeaseLost`, `JobOutcome`, `JobContext`, `JobExceptionHandler`), `voltis/queue` (`QueueManager`, when injected), `voltis/session` (`SessionManager`, when injected, and the session's events, to listen to), `voltis/mail` (`MailManager`, when injected, `MailView`, `text`, `MailAttachment`, and the mail events, to listen to), `voltis/view` (`html` and `Template`, in a mail view), `voltis/auth` (`AuthManager`, `PasswordManager`, `EmailVerifier` and `MagicLinkManager`, when injected, the auth events, to listen to, and the bases an auth mail class extends) | Infrastructure — it depends on its own contracts, which Infrastructure implements |
| `Infrastructure/` | Schema, repositories, read models, adapters, custom validation rules, providers | `voltis/database`, `voltis/system` (`ServiceProvider`), `voltis/container`, `voltis/datetime`, `voltis/validation` (`ValidationRule` and its types, in a custom rule), `voltis/auth` (`userColumns()`, in the users table's declaration) | `voltis/http`, Interface |
| `Interface/` | Controllers, routes, requests, resources, views, CLI commands, middleware, facades | `voltis/http`, `voltis/console`, `voltis/view` (`View`, `html`, `raw`), `voltis/container` (facades), `voltis/events` (the `Events` facade, `events()`), `voltis/queue` (the `Queue` facade, `queue()`), `voltis/mail` (the `Mail` facade, `mail()`, in route closures and controllers), `voltis/session` (`SessionSchema`, `SessionMiddleware`, `SessionLockMiddleware`), `voltis/auth` (the `Auth`, `Passwords`, `EmailVerification` and `MagicLinks` facades, their helper twins, and the middleware that load and require the signed-in user, in routes and controllers), `voltis/database` on the tier-1 path (`db()`, `InferRow`) | Infrastructure, except the tier-1 path: a table repository, or a `Schema/` table declaration (for the query builder, or a resource's row type) |
| `resources/` | Browser code: Vue pages and components, the Vue router's route lists, the front end's entry and client | `voltis/client`, `vue`, `vue-router`, and server files that import nothing (page-path files, plain type files) | every other `voltis/*` path, and any server file that imports one |

- Domain never imports Application or Infrastructure
- **Application never imports Infrastructure.** It depends on its own contracts, in `Application/Contracts/` — repository, read-model and service interfaces, imported type-only — and the module's service provider binds each one to the Infrastructure class that implements it
- **Contracts belong to the Application layer.** A contract states what a use case needs, so it lives with the code that depends on it, not with the classes that implement it, and every dependency between the two layers points one way: Infrastructure implements Application's contracts and imports the types they name, such as a read model's DTOs. A contract's methods take and return domain types and Application DTOs, never `voltis/database`'s row types or query builders. An aggregate repository's contract extends `AggregateRepositoryContract<Root>` from `voltis/application` and declares only the module's own finders, so nothing is restated. The reasoning is in `docs/architecture/module-structure.md` (*Contracts belong to the Application layer*), and the binding in its *Where contracts are bound*
- **A contract several modules depend on has two homes — a choice, made by how much the capability owns.** A thin one (one interface and one adapter, with no rules or data of its own, such as a shipping-rate calculator that only wraps a carrier's API) can live in `shared/Application/Contracts/`, implemented in `shared/Infrastructure/Services/` and bound in `SharedModule`'s `register()`; modules import it through `@shared/Application/Contracts/…`. A capability with rules or data of its own (payments, with their charges, refunds and ledger) gets a module of its own (`modules/Payments/`), and other modules depend on the contracts in its `Application/Contracts/` or on its application services. Either way, a consuming module depends only on the contract or service, never on the provider's Domain or Infrastructure; the provider binds its own contracts; and dependencies between modules stay one-way. An aggregate's repository contract never lives in `shared/`: aggregates belong to a module
- **A tier-1 controller injects its table repository directly**, with no interface between: a `TableRepository` hands back the rows themselves, with no domain to protect. Tier-2 repositories are reached through their contracts, by handlers and services
- An aggregate repository is the only place that knows about both the entity and the row (`toDomain` / `toRow`); a table repository hands the row back as it is
- Domain services live in `Domain/Services/` and may depend only on other domain types and framework utilities — never on Infrastructure
- CLI commands live in `Interface/Commands/` because the CLI is another interface to the application, like HTTP
- Jobs live in `Application/Jobs/` because they orchestrate application work asynchronously and are not an external interface
- **Domain events never leave their module.** Another module may import a module's application events (`Application/Events/`) and listen to them, never its domain events (`Domain/Events/`); a module that wants another to react to a domain event publishes it as an application event, with `events.publish(OrderPlaced, OrderPlacedEvent)` or a publisher, the application event building itself with a static `from()`. A convention, kept by these rules and the docs: nothing checks it at runtime
- **An event carries ids and plain values.** An event with listeners that holds an object the ORM handed out — a row, an entity built inside a request, a document or collection read off one — is refused with `EventPayloadError`, at the dispatch, or before the commit that releases or declares it sends any SQL. An event a queued listener hears travels as plain data, so a value object, a `Map` or a `Set` in it is refused too (`JobPayloadError`)
- **A queued listener is a `Listener` declaring `queued = true`**, registered with `events.listen()` as any listener is. Its turn queues one delivery, which a queue worker runs in a scope of its own, with the options its statics declare (`queue`, `connection`, `delay`, `maxAttempts`, `timeout`, `backoff`) over `config/queue.ts`. It hears application events only — one registered for a domain event fails the boot — and has no `failed()` hook
- A module wires its reactions to events in its own `events()` hook, never in `config/*.ts`
- **A module declares the jobs it runs on a timetable in its own `schedule()` hook**: `schedule.job(SyncCalendarJob).everyFiveMinutes()`, or `.dailyAt("09:00").timezone("Europe/London")`, or `.cron(...)`. `job()` takes what a `queue()` call takes, so the same job with another payload is another entry. An entry is read in the zone it names, or in `app.timezone`, and everything about it is checked at boot. A queue worker queues each run as it comes due, one worker per run however many there are, and a run that came due while no worker was running is queued once when one next starts. A schedule that belongs to no one module goes in `SharedModule`'s hook, with its job in `shared/Application/Jobs/`: the `JobKernel` file declares exception handlers, never schedules
- **`voltis` is not a queue name an app can use.** It is the queue the framework keeps for its own jobs, such as the hourly prune of finished jobs. Every worker serves it, whatever `--queue` it was started with, and it is refused on a job, a queued listener, a call, `defaultQueue` and `--queue`

## Module entry point

Every module has a `<ModuleName>Module.ts` at its root. Voltis auto-discovers modules at boot time — no manual config needed.

Two locations are scanned:
- `modules/<ModuleName>/<ModuleName>Module.ts` — feature modules
- `shared/<Prefix>Module.ts` — the shared module (`shared/SharedModule.ts`), placed directly inside `shared/` alongside the shared domain base classes

**A feature module's `register()` holds its explicit container registrations, and binds no contract itself.** Voltis builds a type dependency map from the TypeScript AST at boot time, and a concrete class auto-resolves from it, transient, with no registration. A module's `register()` hands its service providers to `this.registerServiceProviders(container, [...])` — each provider's `register()` binds the module's Application contracts to their Infrastructure classes, by the interface's name, since Voltis cannot pick an implementation for an interface — and registers a concrete only to give it another lifetime: a facade's backing service as `container.singleton(...)` or `container.requestScoped(...)` (`CalendarModule`). `boot()` calls `this.bootServiceProviders(container)`. The shared module, which has no provider, binds an app-wide contract in its own `register()`.

Boot sequence: `register()` on ALL modules → `events()` on ALL modules → `schedule()` on ALL modules → `boot()` on ALL modules → server accepts requests. Modules run each hook in the order of their file paths, by code unit, in development and in a build alike.

## Controller pattern

Controllers use instance methods. `bindController()` from `voltis/http` exposes a controller definition's action methods as route references, so a route names one as `CalendarController.index`, and the container resolves the controller, with its constructor dependencies, to run it.

```typescript
// modules/Calendar/Interface/Controllers/CalendarController.ts
export class CalendarControllerDefinition extends Controller {
    async index(context: Context): Promise<HttpResponse> {
        return context.response.json({ events: [] });
    }
    async show(context: Context): Promise<HttpResponse> {
        return context.response.json({ id: context.request.params.id });
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

Route files accept either a bound controller action or an inline closure:

```typescript
router.get('/calendar', CalendarController.index);
router.get('/health', (context) => { return context.response.json({ ... }); });
```

## CLI commands and jobs

CLI commands are not the same as Application Actions, and the two words keep them apart.

- `Interface/Commands/` contains command-line entrypoints
- `Application/Actions/` contains application state changes, each carried out by its handler
- `Application/Jobs/` contains queued/background work

```typescript
// modules/Calendar/Interface/Commands/SyncCalendarCommand.ts
export class SyncCalendarCommand extends ConsoleCommand
{
    // TODO: define signature/description and dispatch application work
}

// modules/Calendar/Application/Jobs/SyncCalendarJob.ts
export class SyncCalendarJob extends Job<{ calendarId: string }>
{
    public static override maxAttempts = 5;

    public constructor(private readonly calendarSync: CalendarSyncServiceInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.calendarSync.sync(this.payload.calendarId, this.context.signal);
    }
}
```

## Repository pattern

Inheritance chain (always followed, no exceptions), in one of two tiers:

```
voltis/database TableRepository / AggregateRepository   ← the framework bases: finders and staging
        ↓ extends
shared/Infrastructure/Persistence/TableRepository / AggregateRepository   ← the app's own bases, forwarding every generic
        ↓ extends
CalendarEventRepository   ← an AggregateRepository over calendarEvents, implementing toDomain / toRow
```

A repository finds and stages; the commit methods on the bases that run application work (`Service`, `Handler`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber`, `Job`) write what was staged.

- **Tier 1, `TableRepository<typeof table>`** hands back the table's rows as tracked objects in the declared shape. `bun voltis create:repository <Name> --table=<table>` scaffolds one.
- **Tier 2, `AggregateRepository<typeof table, Root, Parts>`** maps each row to an aggregate root and back through `toDomain` / `toRow`, with the parts the root owns. `create:repository --aggregate` scaffolds one, mapping the root named after it from the module's `Domain/Entities/`.
- **A tier-2 repository's contract** (`Application/Contracts/<Name>RepositoryInterface.ts`) extends `AggregateRepositoryContract<Root>` from `voltis/application` — `find()`, `findOrFail()`, `findMany()`, `stage()`, `remove()` and `unstage()` — and declares only the module's own finders, plus `hardDelete()` or a verb its table's options add (`restore()`, `versionOf()`, `expectVersion()`) when its handlers need one, in the repository's own signature. Declare an option's verb only when the table has the option: the compile error those verbs give on a table without it does not reach through a contract, so a call there fails at runtime instead. The key type defaults to the root's id type; a composite key passes its key object as the second argument. Every `AggregateRepository` implements the contract, so the repository satisfies the module's contract with nothing restated; declaring `implements <Name>RepositoryInterface` on the repository has the compiler check the module's own finders as well. `create:repository --aggregate` prints the steps: declare the contract, bind it, inject it.

Concrete repos always extend the shared base of their tier (`@shared/Infrastructure/Persistence/TableRepository` or `AggregateRepository`), never a `voltis/database` class directly. From `voltis/database` they import the declaration's types (`InferRow`, `InferInsert`) and the helpers a repository declares with (`relations()` and its kinds, `parts()` and its kinds) — never a base class.

## Import aliases

| Alias | Maps to | Use for |
|---|---|---|
| `voltis/application`, `voltis/auth`, `voltis/config`, `voltis/console`, `voltis/container`, `voltis/database`, `voltis/datetime`, `voltis/domain`, `voltis/encryption`, `voltis/events`, `voltis/exceptions`, `voltis/hashing`, `voltis/http`, `voltis/job`, `voltis/logging`, `voltis/mail`, `voltis/pagination`, `voltis/queue`, `voltis/routing`, `voltis/server`, `voltis/session`, `voltis/storage`, `voltis/system`, `voltis/utilities`, `voltis/validation`, `voltis/view` | Framework public API (one entry per channel/module — the framework `package.json` `exports` map) | Importing framework features |
| `voltis/vite` | The framework's Vite plugin, `voltis({ entries })` | An app's `vite.config.ts` only: it runs inside Vite, never in the app, and needs `vite` as a dev dependency |
| `voltis/client` | The browser client, `VoltisClient`, with its errors | Browser code under a `resources/` folder only: JSON requests to the app's own address, with the session's cookie and its CSRF token. The one `voltis/*` path browser code imports |
| `@modules/*` | `./modules/*` | Cross-module imports |
| `@shared/*` | `./shared/*` | The shared tree: base classes, app-wide contracts and app-wide wiring |
| `@config/*` | `./config/*` | Config files |
| `@bootstrap/*` | `./bootstrap/*` | Bootstrap files |
| `@app/*` | `./` | Root catch-all |

Never use deep relative paths across layers. Relative paths only within the same directory. `#voltis/*` is the framework's own, for its internal files: an app cannot import through it.

## Configuration access

Never reach for `process.env` or `Bun.env` directly in userland. Every environment variable the app relies on must be declared in `env.schema.ts` (typed, validated, and coerced at boot), read via the `env()` helper inside `config/*.ts` files, and consumed everywhere else via the global `config()` helper or `app().config()`.

- `env()` is only valid inside `env.schema.ts` and `config/*.ts`. Calling it outside the config-loading phase throws `EnvAccessError` at runtime.
- `config('namespace.key')` or `config.getOrFail('namespace.key')` is the only sanctioned runtime accessor for configuration values.
- Module-specific configuration must be declared via the `config()` hook on the module class, returning a namespaced contribution merged into the global config tree.

This keeps the contract of "what this app needs to run" visible in one place and guarantees every value is typed and validated before any module sees it.

## Naming conventions

- Contracts: `CalendarEventRepositoryInterface` (`Interface` suffix, no `I` prefix), in the module's `Application/Contracts/`
- Tables: `<Name>Table.ts` exporting a camelCase reference over the snake_case SQL name (`CalendarEventsTable.ts` exports `calendarEvents` over `'calendar_events'`)
- Service implementation suffixes are role-based:
  - Adapters: `GoogleCalendarAdapter` (`Adapter` suffix, external provider/protocol integration)
  - Services: `CalendarSyncService` (`Service` suffix, internal orchestration/business-facing service)
  - Exporters: `IcsFileExporter` (`Exporter` suffix, output transformation/export concern)
  - Clients: `GoogleCalendarClient` (`Client` suffix, low-level API/SDK communication)
  - Other precise roles are allowed when clearer than generic names
- Domain service names are role-based and precise:
  - `CalendarEventConflictChecker`
  - `CalendarAvailabilityCalculator`
  - `CalendarReschedulingPolicy`
  - Avoid generic names like `CalendarDomainService`
- Repositories: `CalendarEventRepository`, named after what they persist; an in-memory implementation of a contract takes the `InMemory` prefix (`InMemoryCalendarEventReadModel`)
- Module entry: `CalendarModule`
- Application actions/queries: paired folder with `<Name>Action.ts` + `<Name>Handler.ts` and `<Name>Query.ts` + `<Name>Handler.ts`
- CLI commands: `SyncCalendarCommand` (`Command` suffix, lives in `Interface/Commands/`)
- Jobs: `SyncCalendarJob` (`Job` suffix, lives in `Application/Jobs/`)
- Mail classes: `EventReminderMail` (`Mail` suffix, lives in `Application/Mail/`); mail views: `EventReminderMailView` (`MailView` suffix, lives in `Application/Mail/Views/`, with the module's mail layouts and components in its `Layouts/` and `Components/`, and those several modules use under `shared/Application/Mail/Views/`)
- Domain events: plain past-tense facts, `CalendarEventCreated` (no suffix, lives in `Domain/Events/`); application events: `CalendarEventCreatedEvent` (`Event` suffix, lives in `Application/Events/`). The two kinds never share a name, so a module that publishes one as the other needs no import alias
- Listeners: named for what they do, `SendWelcomeEmail`; subscribers for their concern, `AccountNotifications` (both live in `Application/Listeners/`); publishers: `CalendarPublisher` (`Publisher` suffix, lives in `Application/Events/`)
- Service providers: `CalendarServiceProvider` (`ServiceProvider` suffix, lives in `Infrastructure/Providers/`)
- Custom validation rules: `PostcodeRule` (`Rule` suffix, lives in `Infrastructure/Validation/Rules/`, or `shared/Infrastructure/Validation/Rules/` for a rule several modules use)
- Facades: `Calendar` (**plain name, no `Facade` suffix** — matching the framework's `Hash` / `Lockbox` / `Clock`; lives in `Interface/Facades/`, generated by `create:facade`; the optional helper twin is camelCase — `calendar()`)
- Page-path files: `calendar.pages.ts` exporting `calendarPages` (lives in `Interface/Routes/`, beside the module's `*.routes.ts`); plain type files: `CalendarEventJson` beside its resource, `CreateEventInput` beside its request. Each imports nothing
- Vue pages: `CalendarIndex.vue` (PascalCase, no suffix, lives in the module's `resources/pages/`); the module's route list is `resources/routes.ts`, exporting `calendarRoutes`, typed `PageRoute[]` (`shared/resources/PageRoute.ts`), so every route declares `meta.title`, the page's title, which the router writes into the browser's title with the app's name after it. A route may also say what its page needs of sign-in, which `shared/resources/auth.ts` reads before the page opens: `meta.requiresAuth` sends a visitor who is not signed in to the sign-in page, `meta.requiresVerifiedEmail` sends a signed-in user whose address is not verified to the verify page, and `meta.usesAuth` marks a page that uses sign-in without needing a user, which, in a development build, shows the set-up guide in its place until sign-in is set up (a production build holds no guide). These checks are for the visitor's convenience: the protection is the middleware on the server's routes
- Views: `CalendarView` (`View` suffix, lives in `Interface/Views/`); layouts: `AppLayout` (`Layout` suffix, lives in `Views/Layouts/`); error views live in `Views/Errors/`. One class per file, named after the class
- Controller exception handlers: `CalendarControllerExceptionHandler` (`ControllerExceptionHandler` suffix, lives in `Interface/Controllers/Exceptions/`)
- Global exception handlers: `ValidationExceptionHandler`, `AuditExceptionHandler` (`ExceptionHandler` suffix, no `Controller` infix). Live in `shared/Interface/Exceptions/` for app-wide handlers, or `modules/<Module>/Interface/Exceptions/` for module-scoped ones. Declared on the `exceptionHandlers` field of the userland `HttpKernel` class in `bootstrap/HttpKernel.ts` (which extends `HttpKernelDefinition` from `voltis/http`).

## Key distinctions

- **Entity** — business rules and behaviour, lives in Domain. Has a unique identity (`id`).
- **AggregateRoot** — an Entity that acts as the entry point for a cluster of related objects. External code only ever holds a reference to the root, never to its internals directly. `voltis/domain`'s `AggregateRoot` extends its `Entity` and holds domain events; the app's shared `AggregateRoot` extends `voltis/domain`'s `AggregateRoot` directly, not the shared `Entity`, so anything every root should share goes in the shared `AggregateRoot` too.
- **Aggregates belong to a module — there are no shared aggregates.** A root lives in its module's `Domain/Entities/` and its repository in that module's `Infrastructure/Persistence/`; `shared/Domain/` holds only the bases a root extends. An aggregate several modules need gets a module of its own, and the others refer to it by id and read or change it through that module's application services, so its rules keep one owner. A table no single module owns may still live in the shared `Schema/`, with a shared table repository. `create:repository --aggregate` refuses `--shared` for this reason; the decision and its reasoning are in `docs/architecture/module-structure.md` (*Aggregates belong to a module*).
- **ValueObject** — an immutable, self-validating typed wrapper with no identity (e.g. `EventTitle`, `EventDate`). Two value objects with the same value are considered equal.
- **Domain Service** — pure domain logic that does not naturally belong on an Entity or ValueObject. Lives in `Domain/Services/` and must not depend on Infrastructure.
- **Application Service** — application-layer coordination that is neither a domain rule nor an infrastructure adapter: per-request/per-invocation state holders (the current visit — the natural backing for a request-scoped facade) and orchestration shared by several handlers that does not merit an Action/Query pair. Lives in `Application/Services/` and extends the shared `Service` base. May depend on domain types and the module's contracts, never on Infrastructure — the standard application-layer constraint. Distinct from **Domain Service** (pure business logic, `Domain/Services/`) and from Infrastructure `Services/` (technical adapters, clients, exporters). The example-app's `CalendarVisit` (behind the `Visit` facade) is the canonical shape.
- **Domain exception** — signals a business rule violation. Extends `DomainException` from `voltis/exceptions`. Lives in `Domain/Exceptions/`. **Must not import from `voltis/http`** — no status codes, no framework coupling. Translated to an HTTP response at the interface boundary by a `ControllerExceptionHandler` or `HttpExceptionHandler`. The shared base enables catch-all handler registrations: `{ exceptions: [DomainException], handler: AuditHandler }` matches every subclass automatically via prototype-chain dispatch.
- **Application exception** — signals an application-layer coordination failure (not a domain rule violation). Extends `AppException` from `voltis/exceptions`. Lives in `Application/Exceptions/`. Same rule: no `voltis/http` import. Mapped to HTTP at the interface boundary. `{ exceptions: [AppException], handler: ... }` catches the whole application exception family.
- **Row** — a table's inferred persistence shape, `InferRow<typeof calendarEvents>`, never a hand-written class. A table repository hands it back as a tracked object; an aggregate repository maps it to and from the entity (`toDomain` / `toRow`).
- **Model** — the domain model as a layer, the M in MVC: the entities, aggregates and value objects under `Domain/`. Voltis does not require ORM model classes — domain entities and value objects form the application's domain model, while the Schema declarations describe the database structure — so `Model` is never a class suffix.
- **DTO** — a plain data transfer object used to pass data between layers (e.g. Application to Interface). Has no behaviour, no validation, no domain rules. A `readonly` interface or type in `Application/DTOs/`, with no framework base class: read models return DTOs, and resources take them as input.
- **Resource** — HTTP/API response transformer: a class extending `Resource<Input>` from `voltis/http`, in `Interface/Resources/`, whose public, synchronous `toJson(input)` builds a fresh plain object of only the fields it names. Controllers call `PostResource.make(value)` (passing `null` through), `.collection(values)` or `.page(page)` (keeping the page's envelope) — never `page.through(PostResource.make)`, which detaches `make`, so it throws `ResourceInvocationError` at the page's first row (an empty page passes, hiding the mistake). A resource is built with a bare `new`, so it takes no constructor dependencies. API output goes through a resource, never a row or an entity handed to `response.json()`: it whitelists what is sent (a row carries every column, password hashes included), keeps cycles between loaded objects out, and, typed to a named load, makes a forgotten `with()` a compile error. Resources are not frontend assets and must not contain business logic. `bun voltis create:resource` scaffolds one; with `--table` its input is that table's row (`InferRow<typeof table>`), and without, a placeholder alias for the DTO or domain object it shapes.
- **View** — a server-rendered piece of HTML: a class extending `View<Props>` from `voltis/view`, in `Interface/Views/`, whose synchronous `render()` returns an `` html`…` `` template, or another view, such as a layout, to render in its place. A page, a layout and a component are all views; one view places another by constructing it inside a template (`${ new EventCardView({ event }) }`, each value written with a space inside its braces so it stands out from the HTML). A controller answers with `context.response.view(CalendarView, props)`, which constructs the view with a bare `new`, so a view takes its data as props and no constructor dependencies. Every value in a template is escaped by the place it sits in; `raw()` writes a string as HTML, for HTML the app already trusts, and `this.sanitise()` cleans HTML a visitor wrote so it can be shown, keeping a standard list of tags, or what a `SanitisationPolicy` the app built from it keeps. `this.jsonDataBlock()` hands data to a page's scripts, since no value is written into a script block, and `this.attributes()` writes attributes that are there only some of the time. In a form, `this.old(field)` puts back what a field held and `this.errors(field)` lists its validation messages, after a submission that failed validation and was redirected back, and `this.csrfInputField()` writes the hidden `_token` field (`this.csrfMetaTag()` the `csrf-token` meta tag, for a page's scripts); these read the request's session, so the route needs the session middleware. `this.route(name, parameters)` and `this.url(path, query)` build links as paths (`/users/1`), put under the path `app.url` holds, so a page's links work at whatever address the browser reached the app at; `{ absolute: true }` as a third argument gives a full URL built on `app.url`, for a link read away from the page (a canonical link, an `og:url` tag). `this.assets(entry)` writes the tags that load a front-end entry, named by its path from the app's root as `entries` in `vite.config.ts` lists it (`shared/resources/main.ts`): the built files from `public/build/`, read through the build's manifest, or, in development while the Vite development server runs, the entry from that server; each tag carries the nonce, and a file is linked once in a page however many calls need it. A layout marks a place with `${ this.stack("head") }`, between tags, and a view rendered anywhere in the page adds to it with `this.pushTo("head", html`…`)`, which is how a component brings its own stylesheet or script: what is pushed is rendered like any template, is written once however many times it is pushed, and a push to a stack the page never places throws `ViewStackError`. An error view, in `Views/Errors/`, is mapped to a status (or to `default`) with `errorViews` on the HTTP kernel: it takes `ErrorViewProps` from `voltis/http` (the status, the message without the status, the field errors and the request's id, which is what the built-in error page shows) or no props, renders with no session to read, so the form helpers throw in it, and gives way to the built-in page when it fails. A view shapes HTML only: it loads nothing and holds no business logic.
- **Mail class** — one kind of email the app sends: a class extending the shared `MailMessage` (`shared/Application/Mail/MailMessage.ts`, over `voltis/mail`'s), in `Application/Mail/`. An auth mail class is the one exception: it extends the framework's base for its email directly (`PasswordResetMail`, `FirstPasswordMail`, `EmailVerificationMail`, `MagicLinkMail`, `EmailChangeCodeMail` or `EmailChangeNoticeMail`, from `voltis/auth`), which fixes its props, and is named once in `Auth.configure()`. A mail class is written with `subject()` required and `html()`, returning a mail view, or `text()`, written with the `text` tag, or both (nothing derives one body from the other), plus `from()`, `replyTo()`, `headers()` and `attachments()` when it needs them; each may be async. Its data arrives as `this.props`, typed by its generic, and is not there yet in its constructor. It is never built with `new`: `Mail.to(address).send(WelcomeMail, props)`, `queue(...)` and `preview(...)` name the class, and the container builds it, transient, with its constructor's dependencies, so a mail class is exported from a scanned file, which every call checks (`InvalidMailClassError`). Its link helpers (`route()`, `url()`, `signedRoute()`, `temporarySignedRoute()`) always give a full URL on `app.url`, so a link is built once for both bodies. Its statics (`queue`, `connection`, `maxAttempts`, `backoff`, `delay`, `timeout`) set how it is queued, over `config/mail.ts`; one attempt by default, so a queued mail is never sent twice. A queued mail travels as its class and its props, which must be plain data, and is built and rendered by the worker that sends it. Application code injects `MailManager`; the `Mail` facade and `mail()` are for route closures and controllers. A `send()` inside a database transaction is refused (`MailInTransactionError`): `queue()` there, whose mail stands or falls with the transaction, or send from a callback that runs after the commit. A mail class lives under `Application/`, not `Interface/`, since handlers, listeners and jobs send mail and never import `Interface/`.
- **Mail view** — an email's HTML body: a class extending `MailView<Props>` from `voltis/mail`, in `Application/Mail/Views/`, whose `render()` returns an `` html`…` `` template or another mail view, such as a mail layout (`Layouts/`) around it, with components in `Components/`. Its mail class's `html()` builds it with a bare `new`, so it takes its data as props and no dependencies. Every value is escaped as in a page's view, and its own helpers are the mail class's full-URL links, `styles()`, which checks each declaration a value puts in a `style` attribute (fixed styles are written in the template's own text), and `embed(path)`, which carries an image inside the email as a `cid:` address, besides `sanitise()` and `attributes()`; it has none of a page's form, CSRF, `assets()`, `jsonDataBlock()` or stack helpers. An address in it must be a full URL: a relative or empty one is refused. A page's `View` placed in a mail view, or a mail view in a page, is refused (`ViewKindMismatchError`). A file a mail carries, an attachment or an embedded image, is read only from inside the app's root folder unless the call allows otherwise, never through a symbolic link, and from the disk of the host that sends, a queue worker's for a queued mail.
- **Facade** — a slot-backed abstract class of static methods fronting one of the module's services, in one of two lifetimes. The **singleton** family (`GlobalServiceSlot.forFacade({ facadeName, module, lifetime })` from `voltis/container` — the slot key, label, and boot hint are derived from the two names) fronts a **process-wide singleton**, bound eagerly in the module's `boot()` hook: `Cart.bind(await container.resolve(CartService))`. The **request-scoped** family (`RequestScopedServiceSlot.forFacade(...)`, scaffolded by `create:facade --request-scoped`) fronts a per-request service: it binds a *recipe* in `boot()` — `Visit.bind(CalendarVisit, container)` after `container.requestScoped(...)` in `register()` — and its async reads resolve one instance per request through the ambient request scope, failing loud outside one. A `GlobalServiceSlot` facade must never front a request-scoped service (resolved without a request store it silently degrades to per-call construction) — that is what the request-scoped family is for; small computed values can also ride the `Context` state map. Interface-layer ergonomics for route closures and glue code — Application and Domain layers keep constructor injection. Scaffolded by `create:facade`; lives in `Interface/Facades/` (or `shared/Interface/Facades/` via `--shared`).
- **Schema** — the `table()` declarations under `Infrastructure/Persistence/Schema/`: THE place tables are declared (`bun voltis create:table` scaffolds one). An inline `table()` elsewhere is legal and typed but invisible to `bun voltis schema:validate`, which checks every exported declaration in that directory against the others — keep inline declarations for ad hoc use. Schema files are imported bootless, so nothing in them calls `config()`, `env()`, `db()` or a facade at module scope. A table is declared once, by the module that owns it; another module imports that declaration, since a second `table()` for the same table is a `duplicate-table` finding. A foreign-key column carries its key's exact type — `foreignId()` beside the default `idPrimaryKey()` — and `schema:validate` does not compare the two. Not a migration: nothing is emitted, and the database is kept in step by hand, through the basic migrations in `database/migrations/` that `db:migrate` runs, until full migrations ship. The framework's own tables are the exceptions: the queue's, which `bun voltis queue:install-tables` creates, the session's, which `bun voltis session:install-table` creates, and the mail history's, which `bun voltis mail:install-table` creates. The users table is the one table of the app's own the framework creates: `bun voltis auth:install-tables` creates it from the declaration the app gives `Auth.configure()`, with the columns `userColumns()` declares and its timestamp and soft-delete columns, and leaves the columns the app added for the app to add. The starter kit's own command, `bun voltis users:install` (`modules/Users/Interface/Commands/InstallUsersCommand.ts`), runs it and then adds the kit's own columns (`first_name`, `last_name`). Those commands are the table's starting point: a column the app adds after them comes from a migration in `database/migrations/`, never from the install command.
- **Application Action** — represents an intent to change state. Paired with a Handler, extending the shared `Handler`, that carries it out: it stages through repository contracts and calls `this.commit()`. Lives in `Application/Actions/`. A handler returns at most what the caller needs to refer to the change, such as an id — never domain objects.
- **Application Query** — represents a request to read state. Paired with a Handler that returns DTOs, typically from a read-model contract rather than the repository, which loads aggregates to change them. Lives in `Application/Queries/`. Queries never mutate state.
- **Commit methods** — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` are protected on every base that runs application work: `Service`, `Handler`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber` and `Job`, beside `dispatch()`, which delivers an application event to its listeners now, and `queue()`, which queues a job. A `commit()` writes everything its scope's unit of work staged, whoever staged it, and once its writes stand releases the domain events of the aggregates it wrote, then delivers the events `commit({ events })` declares — a command called in-process has a scope, and a unit of work, of its own, while belonging to its caller's request when called from inside one (its caller's objects stay readable in it, but one the caller's unit of work tracks is staged only there), unless it declares `runsInRequestScope = false`, which runs it outside any scope; a job's attempt has a scope and a unit of work of its own, and belongs to no caller's request. Outside any request scope `discard()` and `clear()` do nothing, `commit()` writes nothing and hands on the events declared on it, which wait for the COMMIT of the transaction around the call, or go out at once outside any transaction, and `afterCommit()` throws `UnitOfWorkUnavailableError` (`no-scope`), so a handler that uses only those three unit-tests over in-memory contracts without a database, its entities' ids assigned by the app (`Identity.uuid()`, `Identity.of()`), since a fake fills no pending id; `transactional()` opens a real transaction wherever it runs. After a scope ends, every one of them is refused (`scope-ended`), as is a `commit()` still running when its scope ends: its writes were never sent, or stand, or stand or fall with the transaction around it, but nothing is applied to the request's objects, and its callbacks and events are dropped. A `transactional()` still running when its scope ends is refused too: its transaction rolls back when its work would start in the ended scope or returns into it, and when the scope ends while its COMMIT is in flight its writes stand but the callbacks and events queued in it are dropped.
- **CLI Command** — command-line entrypoint that lives in `Interface/Commands/` and delegates to application handlers or jobs. Not the same as an Application Action.
- **Job** — queued/background application task that lives in `Application/Jobs/`, extending the shared `Job<PayloadType>`. Jobs orchestrate application work asynchronously and are not HTTP or CLI interface classes. The container builds a fresh instance for each attempt, with constructor and `handle()` injection, so a job class must be transient. The data travels separately, as plain data read through `this.payload`, and `this.context` is the attempt's `JobContext`, its abort `signal` among it. Each attempt runs in a request scope of its own, and `failed(error)` runs on the final failure only. Optional statics (`queue`, `connection`, `maxAttempts`, `timeout`, `backoff`, `delay`, `onLeaseLost`, `runOnce`, `exceptionHandler`) set the job's defaults, over `config/queue.ts`, and a call's options go over those. It is queued with `this.queue(Job, payload, options)` from any base, `Queue.push()` or `queue().push()`; a class injecting `QueueManager` names the field `queues`, since `queue` is the bases' method. A job exists only if every transaction around the call stands. Delivery is at-least-once by default, so a job should be idempotent; one that must never start twice declares `runOnce`.
- **Module config** — each module has its own config file (e.g. `modules/Calendar/config/calendar.ts`) that provides module defaults and can be merged with app-level overrides.
- **A static `create()` factory** — written on the entity class, since the `Entity` base declares neither `create()` nor `reconstitute()`: it makes a new instance, checks the entity's rules, gives it an id — its own (`Identity.uuid()`), or a pending one the commit fills (`Identity.pending()`) — and, on an aggregate root, records its domain events
- **A static `reconstitute()` factory** — written on the entity class too: it rebuilds a stored instance from its id and values, re-checking no rule and recording no event; an aggregate repository's `toDomain()` calls it. The entity class declares its constructor private (the base's is `protected`), so only its two factories make one
- **Migrations** — the MVP ships basic support: plain SQL files in `database/migrations/` at the app's root, named `<number>_<description>.sql`, which `bun voltis db:migrate` runs once on each database, in order, each in a transaction with its row in `app_migrations_scripts`. They are for the app's own tables, never the framework's, whose install commands create them. Full migrations are a later phase whose shape is undecided; they replace this, so nothing in a module prescribes migration files.
- **ExceptionHandler** (channel-agnostic base) — generic abstract class `ExceptionHandler<ContextType>` from `voltis/exceptions`. The shared root for every userland exception handler across every channel: HTTP, the console and jobs. Declares the universal `report(error, context): ExceptionReport` contract — every handler in every channel returns an `ExceptionReport` (or `ExceptionReport.suppress()` as the explicit opt-out), so the single-log-entry rule and reporting semantics are identical across channels. Userland does not extend this base directly — it extends the channel-specific subclass (`HttpExceptionHandler` or `ControllerExceptionHandler` for HTTP, `ConsoleExceptionHandler` from `voltis/console` for commands, `JobExceptionHandler` from `voltis/job` for jobs) and gets the right context and render type automatically. Extend the base directly only when introducing a new channel the framework does not yet provide.
- **ControllerExceptionHandler** — per-controller HTTP class from `voltis/http`. Extends `ExceptionHandler<Context>` and adds an HTTP `render()` returning `Promise<HttpResponse | null>`. Attached to a controller via `protected static override exceptionHandler = MyControllerExceptionHandler;`. Gets first chance at rendering an exception before the global and framework-default layers run. `render()` is non-abstract and defaults to returning `null` (pass-through); `report()` is non-abstract too and defaults to `ExceptionReport.error(...)` built from the thrown error, and an override, declared `override` (the template sets `noImplicitOverride`), returns an `ExceptionReport`. Lives in `Interface/Controllers/Exceptions/`. Can have services injected (resolved through the DI container). Inherited by subclasses automatically via JavaScript static inheritance — declare once on a base controller and all concrete subclasses pick it up.
- **HttpExceptionHandler** (global, HTTP) — app-wide HTTP class from `voltis/http`. Extends `ExceptionHandler<Context>` and adds the same HTTP `render()` as `ControllerExceptionHandler`, but mounts at the app level rather than per-controller. Declared on the `exceptionHandlers` field of the userland `HttpKernel` class in `bootstrap/HttpKernel.ts` (which extends `HttpKernelDefinition`), mapping one or more exception classes to the handler: `{ exceptions: [ValidationException, ...], handler: ValidationExceptionHandler }` — note that `ValidationException` is imported from `voltis/validation`, not `voltis/http`, because it is channel-agnostic (the HTTP layer translates it to a 422 response at the boundary, leaving non-HTTP channels free to translate it however their transport requires). Dispatch walks the thrown exception's prototype chain — the **closest registered ancestor** wins, so specific classes automatically beat their base classes regardless of registration order. Each exception class can be mapped to at most one handler; duplicates are rejected at boot with `DuplicateExceptionMappingError`. Two patterns: **render+report** (override both) and **reporting-only** (override only `report()`, leaving the default no-op `render()` to fall through to the framework default). Lives in `shared/Interface/Exceptions/` (app-wide) or `modules/<Module>/Interface/Exceptions/` (module-scoped). The framework's `DefaultExceptionHandler` always runs as the safety floor for anything no userland handler claims, so this layer is purely additive. The floor answers `RecordNotFoundError` (a repository's `findOrFail()` with its default error, `EntityNotFoundError`, or a builder's `firstOrFail()`) with a 404 and `StaleEntityError` with a 409, each with a generic body and no error-log entry, so a userland mapping is needed only to answer them differently.
- **ConsoleExceptionHandler** (global, console) — the console channel's subclass, `ExceptionHandler<CommandContext>` from `voltis/console`: its `render()` returns an exit code to claim the outcome, or `null` to pass through to the next layer: from a command's own handler to the kernel's handlers, and from those to the framework default. Declared on the `exceptionHandlers` field of the userland `ConsoleKernel` class in `bootstrap/ConsoleKernel.ts`, with the same prototype-chain dispatch as HTTP, or attached to one command through its `static exceptionHandler`, which gets first chance at that command's exceptions, as a `ControllerExceptionHandler` does for its controller. A command that runs outside any scope (one declaring `runsInRequestScope = false`, or any command on the bootless tier) meets only the framework default, as does a failure before any command runs (resolution, parsing).
- **JobExceptionHandler** (global, jobs) — the job channel's subclass, `ExceptionHandler<JobContext>` from `voltis/job`: its `render()` returns a `JobOutcome` — `JobOutcome.retry()`, `JobOutcome.fail()` or `JobOutcome.drop()` — or `null` to pass through to the next layer: from a job's own handler to the kernel's handlers, and from those to the framework default, which retries until the job's attempts are used, then fails. A retry past the last attempt is a failure. Declared on the `exceptionHandlers` field of the userland `JobKernel` class in `bootstrap/JobKernel.ts`, with the same prototype-chain dispatch as HTTP, or attached to one job through its `static exceptionHandler`. Lives in `Application/Jobs/Exceptions/<Name>JobExceptionHandler.ts`.
- **Future channel handlers** — a new channel gets its own channel-specific subclass of `ExceptionHandler<ContextType>`. Each channel's handlers are independent of the others: separate context types, separate render contracts, separate resolvers, registered separately. The only thing they share with one another is the `report() → ExceptionReport` contract inherited from the channel-agnostic base, so the userland reporting pattern looks the same regardless of which channel triggered the error.

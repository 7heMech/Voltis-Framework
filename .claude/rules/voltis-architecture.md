# Voltis Architecture Rules

Voltis is built as a modular TypeScript framework.

## Core structure
- All framework source code lives under `src/modules`
- Each framework concern belongs to its own module
- Examples of modules: `Http`, `Database`, `Config`, `Domain`, `Application`, `Events`, `Security`, `Server`, `System`, `Utilities`
- Do not place unrelated framework concerns into the wrong module
- Prefer extending an existing module before creating a new one, unless the concern is clearly separate

## Module boundaries
- Modules should remain focused and cohesive
- A module should expose a clean public API through its own `main.ts` when needed
- Internal implementation details should stay inside the module
- Avoid tight coupling between modules

## Responsibility rules
- `System` contains high-level application bootstrapping and framework orchestration
- `Http` contains request/response handling, HTTP kernel concerns, context objects, enums, and HTTP-specific abstractions
- `Server` contains concrete server management and server runtime responsibilities
- `Config` contains configuration loading and config access patterns
- `Database` contains database abstractions, migrations, and persistence-related concerns
- `Domain` contains the domain layer's pure bases (`Entity`, `AggregateRoot`, `ValueObject`, `DomainEvent`, `Identity`), exported via `voltis/domain`: no IO, and nothing from the persistence layer
- `Application` contains the application layer's bases, `Service` (application services), `Handler` (action and query handlers), `Job` (background work, with a payload of plain data), `Listener` and `Subscriber` (reactions to events), `ApplicationEvent` and `Publisher` (a declaration-only class whose static `publish()` makes a module's domain events public as application events), exported via `voltis/application`: constructor-free classes whose protected `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` reach the calling scope's unit of work through `UnitOfWorkGateway`, whose protected `dispatch()` reaches the event dispatcher through `EventDispatchGateway`, and whose protected `queue()` reaches the queue through `QueueGateway`, as `Controller`, `Middleware` and `Command` do (a command called in-process has a scope, and so a unit of work, of its own, while belonging to its caller's request when called from inside one — its caller's objects stay readable in it, but one the caller's unit of work tracks is staged only there — unless it declares `runsInRequestScope = false`, which runs it outside any scope). It also exports the types application code is written against, `CommitOptions`, `TransactionalOptions` and `AggregateRepositoryContract` (which a module's repository contract in `Application/Contracts/` extends): all three are declared by the Database module and re-exported type-only, since Database cannot import Application. It is the application LAYER, not the System module's `Application` class, which boots the app
- `Events` contains the in-process event system, exported via `voltis/events`: the `DispatchableEvent` root every event extends, the `EventDispatcher` (also behind the `Events` facade and the `events()` helper) that delivers an event to its listeners one at a time and awaits each — a queued listener's turn queues one delivery instead, through the queue the Queue module connects at boot (`connectQueuedDelivery()`) — and refuses an event with listeners that holds an object the ORM handed out (`EventPayloadError`), and the listener registry, filled at boot by every module's `events()` hook and fixed after. It also holds `FrameworkEvent`, the root of the events the framework itself dispatches: application code listens to one and can never dispatch one (`FrameworkEventDispatchError` on every public path, and a queued listener on one fails the boot), and a framework module takes its `FrameworkEventDispatcher` from `connectFrameworkEvents()` in its `register()`, a seam the kernel closes before any application code loads. It never imports Database, Job or Queue
- `Job` contains the job runtime, exported via `voltis/job`: the `JobKernel` that runs one attempt at a job in a `JOB` frame and a clean async context of its own, `JobContext`, `JobOutcome`, `Backoff`, the exception chain (`JobExceptionHandler`) and `JobPayloadCodec`, the boundary a job's data crosses, and `FrameworkJobRegistry`, where the framework's own jobs are found by a string-literal key, since its classes are not scanned. The `Job` base is in `Application`. `Job` knows nothing of queues, drivers or workers
- `Queue` contains the queue, exported via `voltis/queue`: `QueueManager` (also behind the `Queue` facade and the `queue()` helper), which checks a job and places it where the transactions around it can decide its fate, and does the same for the deliveries the event dispatcher queues to queued listeners, the driver contract and its drivers, and the worker `queue:work` runs (`QueueWorker`), with the lease thread that keeps its running job's lease while the job's code may block the main thread, and the supervisor `queue:start` runs (`QueueSupervisor`), a detached process that keeps N `queue:work` processes running, restarting one that crashes, without booting the app itself. It also holds the schedule (`Queue/Scheduling/`): the entries each module's `schedule()` hook declares, fixed at boot, which every worker's `ScheduleRunner` arms with the framework's own stepped timers, one worker's claim queueing each run, and the framework's own jobs (`Queue/FrameworkJobs/`), which go on the reserved `voltis` queue every worker serves. It depends on `Job`, never the reverse: `Application` reaches it only through `QueueGateway`, and neither `Database` nor `Job` imports it
- `Session` contains the session, exported via `voltis/session`: `SessionSchema`, which declares the typed keys a module's session values are read and written through; `RequestSession`, the session one request sees, handed out by `context.session`; `SessionMiddleware`, which starts a request's session, and `SessionLockMiddleware`, which makes one session's requests take turns on a route, both kept with their module in `Session/Middleware/` as `Logging/Middleware/` is; the session's events (`Session/Events/`), framework events dispatched once the save they report stands; `SessionDevice`, read from a session's user agent by the one class that imports the parsing library (`Session/Devices/UserAgentDescriber`), nothing of which is exported; `SessionManager`, the store as code outside a request reaches it, which lists a user's sessions, revokes them and prunes expired ones; the framework's own prune of expired sessions (`Session/FrameworkJobs/PruneExpiredSessionsJob`), registered from the module's `boot()`, since Session comes before Queue, and scheduled hourly on a database queue connection; and the driver contract and its database driver, with the table `session:install-table` creates. The HTTP kernel saves a request's session and sends its cookie as it finalises the response, through a contract of Http's own (`Http/Session/Contracts/RequestSessionBinding`) that `SessionLifecycle` implements, so Http imports the Session module's types and none of its code
- `View` contains the server-side view layer, exported via `voltis/view`: the `View` base a page, a layout or a component extends, whose `render()` returns a template; the `html` tag, which makes a template without building a string, and `raw()`, which marks a string as HTML to write unescaped; and `ViewRenderer`, which compiles each template once, at its first render, and writes every value by the place it sits in — escaped between tags and in a quoted attribute, and in a URL attribute as one whole URL whose scheme must be allowed, a blocked one written as `about:invalid` and logged on the `View` channel — and refuses a value where none can be written safely (`TemplatePositionError`) or that is not something a template can hold (`UnrenderableValueError`). It also holds `HtmlSanitiser`, which cleans HTML a visitor wrote down to what a `SanitisationPolicy` keeps (the standard policy when none is given, or one an app builds from it, never below a floor that keeps scripts, forms and event handlers out, with images limited to named hosts, a pasted inline picture and a frame from a named host as what a policy can add within limits the sanitiser enforces) and is the one file that imports the sanitising library, and the helpers a view calls on itself: `sanitise()`, `jsonDataBlock()` for handing data to a page's scripts, and `attributes()` for a set of attributes. It knows nothing of HTTP: a controller renders a view with `response.view()`, which the Http module implements over the renderer (`Http/View/`), so View never imports Http. The request's content security policy nonce is Http's too (`context.cspNonce`): when the configured policy holds `{csp-nonce}`, the stamper writes it into the header and the renderer onto the tags a view's templates emit
- `Security` contains hashing, encryption, and security-specific utilities
- `Utilities` contains userland-facing, module-agnostic value primitives (`Result`, `ByteSize`), exported via `voltis/utilities` — see the section below

## The Utilities module (`voltis/utilities`)

`src/modules/Utilities` is the single home for **userland-facing, module-agnostic value primitives** — small, composable classes that complement the framework without belonging to any specific module. Current inhabitants: `Result` (typed success/failure returns), `ByteSize` (IEC byte-count factory), `StringLeafWalker` (prototype-safe per-leaf string transform over nested structures), `BracketKeyExpander` (bracket-notation key expansion into nested objects / arrays), `PromiseSettlement` (bounded waiting on a promise), `PrototypeSafeJson` (prototype-safe JSON parsing and sanitising — the framework's one answer to JSON prototype pollution), and `PlainDataCodec` (the boundary data crosses into a JSON store and back — what counts as plain data for a job's payload, a queued event and a session's values, with a module's own classes carried or refused through a `PlainDataExtension`).

When adding a small helper, ask once: **"should this live in Utilities?"** It belongs there only when ALL of these hold:

- The semantics are module-agnostic — nothing HTTP-, database-, or logging-specific about what it *means* (its first consumer may well be one module; `ByteSize` arrived with `http.maxBodySize` but is just byte arithmetic).
- It is a pure value primitive: plain input/output, no DI registration, no global state, no framework lifecycle.
- It is deliberately public userland API, worth the surface it adds to `voltis/utilities`.
- A second consumer is plausible — another module or userland generally — not merely imaginable.

When any of these fail, the helper belongs inside its owning module and stays internal there. **Utilities are rare and intentional: most features add none.** Do not propose a new utility by default — flag the question only when the criteria above genuinely hold, and prefer "keep it module-internal now, promote later if a real second consumer appears".

Rules that follow:

- **One import path.** A utility lives only on `voltis/utilities` — never also re-exported from another module's `main.ts`.
- **One directory per utility.** Each utility lives in its own directory `Utilities/<Name>/` — the utility class at its root, an `Errors/` subdirectory for its typed errors, and any other source files it needs co-located (e.g. `Utilities/BracketKeyExpander/BracketKeyExpander.ts` + `Utilities/BracketKeyExpander/Errors/KeyExpansionError.ts`). This keeps a utility and its errors cohesive as the module grows. All current utilities follow this convention.
- Class-first like everything else; stateless static-method classes (`ByteSize`) are the canonical shape.
- Tests are module-local: `src/modules/Utilities/tests/Unit/<Name>.test.ts`.
- Every utility gets a docs page under `docs/utilities/` and an index entry — see the documentation rules.

## Design philosophy
- Prefer elegant, simple architecture over clever abstractions
- Prefer explicit code over magic
- Prefer maintainability over short-term convenience
- Write framework code in a Laravel-inspired style: readable, expressive, practical, and developer-friendly

## Using the Config module when adding new modules

The Config module is fully built and must be used when new modules or features introduce tuneable values. Voltis has two kinds of module, and they declare their settings in different places:

- **A framework module** (`<Name>FrameworkModule`, extending `FrameworkModule`) has `register()`, `boot()` and `shutdown()` hooks, and no `config()` hook. Its settings live in the app's own `config/<namespace>.ts` file (`config/database.ts`), which every app must have, so a missing file fails the boot. A default for an optional setting is a named constant applied where the value is read (`DEFAULT_TRACKED_OBJECT_WARNING_THRESHOLD`), never a literal inside a class's logic, and the shipped `config/*.ts` files write each default out, so an app sees every setting it can change.
- **A userland module** (`modules/<Name>/<Name>Module.ts`, extending `Module` from `voltis/system`) may declare a `config()` hook, which returns its defaults under the module's own namespace for the framework to merge into the config tree (`CalendarModule`, over `modules/Calendar/config/calendar.ts`).
- Either kind reads its settings at runtime through `config('namespace.*')`.
- Declare new env vars in `env.schema.ts` as `optional: true` (for module-specific vars) or with a `default` (for framework-wide vars).
- Never reach for `process.env` or `Bun.env` directly anywhere in the framework.

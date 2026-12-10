# Facades & App-Level Helpers

Voltis ships a small family of global access surfaces: **app-level helpers** — plain functions like `config()`, `log()`, and `app()` — and **static facades** — classes of static methods like `Hash`, `Lockbox`, and `Clock`. Both hand you a framework service without wiring it through the container, and both sit on the same mechanism underneath: a global slot bound once at boot.

Facades come in two lifetimes. The **singleton** family (the default, and everything up to [Request-scoped facades](#request-scoped-facades) on this page) fronts one process-wide service instance. The **request-scoped** family fronts a service that lives for one request or console command, resolved per call through the ambient request scope — for state that must never be shared across concurrent requests.

This page covers what ships built in, when to reach for one instead of constructor injection, and how to add your own facades with `create:facade`.

## The built-in surface

| Surface | Import | What it gives you |
| --- | --- | --- |
| `config()` (+ `.get` / `.getOrFail` / `.has`) | `voltis/config` | The merged config tree, readable anywhere after boot. |
| `env()` | `voltis/config` | Validated env values — valid **only** inside `env.schema.ts` and `config/*.ts` during config loading; throws anywhere else. |
| `log()` | `voltis/logging` | The root `Logger` — `log().channel('Billing').info(...)`. |
| `app()` | `voltis/system` | The running `Application` instance. |
| `hash()` / `Hash` | `voltis/hashing` | The `HashManager` — `Hash.make`, `Hash.verify`, `Hash.needsRehash`, … |
| `lockbox()` / `Lockbox` | `voltis/encryption` | The `EncryptionManager` — `Lockbox.encrypt`, `Lockbox.decrypt`, `Lockbox.forPurpose`, … |
| `clock()` / `now()` / `today()` / `Clock` | `voltis/datetime` | The bound `Clock` and its shortcuts — freezable in tests via `Clock.freeze(...)`. |
| `db()` / `DB` | `voltis/database` | The default `DatabaseConnection` (or a named one via `db('analytics')`) — `DB.select`, `DB.transaction`, `DB.sql`, `DB.stats`, and the [query builder's](../database/query-builder/index.md) entry points `DB.from`, `DB.insert(table)`, `DB.update(table)`, `DB.delete(table)`, `DB.with`, `DB.merge`, `DB.truncate`, … |
| `events()` / `Events` | `voltis/events` | The `EventDispatcher` — `Events.dispatch`, `Events.hasListeners` ([Dispatching](../events/dispatching.md)). |
| `queue()` / `Queue` | `voltis/queue` | The `QueueManager` — `Queue.push(Job, payload, options)` queues a job ([Queueing](../queue/queueing.md)). |
| `mail()` / `Mail` | `voltis/mail` | The `MailManager` — `Mail.to(address).send(WelcomeMail, props)`, `.queue(...)`, `.preview(...)`, and `Mail.mailer(name)` for a mailer other than the default ([Sending mail](../mail/sending-mail.md)). |
| `auth()` / `Auth` | `voltis/auth` | The `AuthManager` — any user, anywhere: `Auth.createUser`, `Auth.deleteUser`, `Auth.findUser`, `Auth.changeEmail`, … ([Creating and deleting users](../auth/creating-and-deleting-users.md)). |
| `passwords()` / `Passwords` | `voltis/auth` | The `PasswordManager` — `Passwords.sendResetLink`, `Passwords.reset`, `Passwords.set`, `Passwords.verify`, … ([Passwords](../auth/passwords.md)). |
| `emailVerification()` / `EmailVerification` | `voltis/auth` | The `EmailVerifier` — `EmailVerification.send`, `EmailVerification.verify`, `EmailVerification.codeStatus` ([Email verification](../auth/email-verification.md)). |
| `magicLinks()` / `MagicLinks` | `voltis/auth` | The `MagicLinkManager` — `MagicLinks.send` ([Magic links](../auth/magic-links.md)). |
| `v` | `voltis/validation` | The schema-building namespace — `v.string()`, `v.schema({ ... })`, … |

A facade and its helper twin are two spellings of the same access: `Hash.make(input)` and `hash().make(input)` reach the same object. Pick whichever reads better at the call site — the framework pairs them deliberately (`Hash` ↔ `hash()`, `Lockbox` ↔ `lockbox()`, `Clock` ↔ `clock()`, `DB` ↔ `db()`, `Events` ↔ `events()`, `Queue` ↔ `queue()`, `Mail` ↔ `mail()`, `Auth` ↔ `auth()`, `Passwords` ↔ `passwords()`, `EmailVerification` ↔ `emailVerification()`, `MagicLinks` ↔ `magicLinks()`).

The signed-in user is not a facade. It belongs to one request, so it is `context.auth` and `context.user`, which a controller reads from its context ([Protecting routes](../auth/protecting-routes.md#reading-the-signed-in-user)). `Auth` is any user, anywhere: a command or a job, which have no request, use it.

## When to use one

Constructor injection stays the first-class way to depend on a service — a controller or service class that needs the `HashManager` should declare it as a constructor parameter and let the container provide it. Facades and helpers exist for the places that *have no constructor to inject into*:

- route closures and plain-function handlers,
- static methods and value objects nothing wired ever constructs,
- config files, small scripts, and glue code.

```ts
// Illustrative — a plain-function route handler has no constructor,
// so the facade is the natural access path.
router.post('/vault/unlock', async (context) => {
    const { pin } = await context.request.json<{ pin: string }>();
    const valid = await Hash.verify(pin, storedPinHash);

    return context.response.json({ valid: valid });
});
```

**The dual-surface guarantee:** every facade-backed framework service is *also* registered in the container, and both surfaces share one instance — `Hash.make(...)` and a constructor-injected `HashManager` hit the same object. Choosing the facade is an ergonomic choice, never a behavioural one.

## Writing your own facade: `create:facade`

The generator scaffolds a facade in the same shape the framework's own `Hash` and `Lockbox` use:

```bash
bun voltis create:facade Cart -m Billing --helper
```

| Input | Meaning |
| --- | --- |
| `name` | Plain facade name — `Cart`, never `CartFacade`. Framework facades carry no suffix and neither do yours. |
| `--module`, `-m` | Target module — the file lands in `modules/<Module>/Interface/Facades/<Name>.ts`. |
| `--shared` | Target `shared/Interface/Facades/` for an app-wide facade instead. |
| `--helper` | Also emit the camelCase helper twin (`cart()`) from the same file. |
| `--request-scoped` | Emit the request-scoped family instead — a recipe-bound facade whose reads resolve per request. See [Request-scoped facades](#request-scoped-facades). |
| `--force` | Overwrite an existing file. |

The generated file is a slot-backed abstract class with a TODO service alias. Two steps make it live — replace the alias with your real service import, then bind the service in your module's `boot()` hook. Fully wired, a facade looks like this:

```ts
// Illustrative — modules/Billing/Interface/Facades/Cart.ts after wiring
// up a userland CartService with a total() method.
import { GlobalServiceSlot, Lifetime } from 'voltis/container';
import { CartService } from '@modules/Billing/Application/Services/CartService';

export abstract class Cart
{
    // The declared lifetime — fed into forFacade below, which validates
    // it against the slot primitive so the two can never drift apart.
    public static readonly lifetime = Lifetime.SINGLETON;

    // forFacade derives the slot key (app.facades.billing.cart), the
    // service label (Cart.*), and the standard bind-it-in-boot message
    // from these two names — the only wiring detail you write.
    private static readonly slot = GlobalServiceSlot.forFacade<CartService>({
        facadeName: 'Cart',
        module: 'Billing',
        lifetime: Cart.lifetime,
    });

    public static bind(service: CartService): void
    {
        Cart.slot.bind(service);
    }

    public static current(): CartService
    {
        return Cart.slot.get();
    }

    public static reset(): void
    {
        Cart.slot.reset();
    }

    // Hand-typed statics delegate per call — never cache the service.
    public static async total(): Promise<number>
    {
        return Cart.current().total();
    }
}

export function cart(): CartService
{
    return Cart.current();
}
```

Every method delegates through `current()` on each call, so a rebind (from a test, for example) is picked up immediately. Write `module` exactly as the module directory is named — PascalCase (`'Billing'`) — which is also what `create:facade` emits; kebab-casing is `forFacade`'s job, never yours. The derived slot key is namespaced `app.facades.<module>.<facade>` (both segments kebab-cased, so the key above is `app.facades.billing.cart`), mirroring the framework's own `voltis.framework.*` keys — the module segment keeps two same-named facades in different modules on separate slots.

## Hand-typed statics — curating the facade surface

The generated facade ships with `bind` / `current` / `reset` and nothing else, on purpose: the real value of a facade is the **hand-typed statics you add**, each a one-line delegation through `current()`. The example-app's `Calendar` facade fronts a query handler:

```ts
// Illustrative — from the example-app's Calendar facade: the statics
// absorb the query-object construction so call sites never build one.
public static async events(): Promise<CalendarEventDTO[]>
{
    return Calendar.current().handle(new GetEventsQuery());
}

public static async eventsBetween(fromDate: Instant, toDate: Instant): Promise<CalendarEventDTO[]>
{
    return Calendar.current().handle(new GetEventsQuery(fromDate, toDate));
}
```

Why this is worth doing:

- **Call sites read like the domain.** `Calendar.events()` says *what* happens; `calendar().handle(new GetEventsQuery())` says *how*. The facade absorbs construction details — query objects, default arguments, option plumbing — once, instead of at every call site.
- **The surface is curated.** A service might expose a dozen methods; the facade publishes the three the interface layer should actually use. That makes it a design tool: the facade is your module's public counter, not a pass-through.
- **Types and autocomplete survive.** Every static carries its real signature — there is no proxy and no `unknown` in the chain, so go-to-definition and refactors keep working. This is exactly why Voltis facades are hand-typed rather than Laravel-style magic proxies.
- **Rebinds stay live.** Delegating through `current()` on every call means a test that `bind`s a stub affects the very next call — never cache the service in a static field.

Keep the statics thin: they delegate and translate arguments, nothing more. Business logic stays in the service, where constructor-injected consumers and tests reach it too.

## Binding at boot

`register()` is synchronous and must not resolve services. `boot()` may be async and runs after every module has registered and the dependency graph has been validated — and before the server accepts its first request. That makes it the binding point:

```ts
// Illustrative — modules/Billing/BillingModule.ts
export class BillingModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.singleton(CartService, CartService);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        Cart.bind(await container.resolve(CartService));
    }
}
```

In plain terms, the two lines do two different jobs. `container.singleton(...)` in `register()` says *"exactly one instance exists, and the container builds it"* — but it hands the facade nothing. `Cart.bind(await container.resolve(...))` in `boot()` *connects the facade to that instance*: fetched from the container once, before the first request, and served from the slot on every call after that. Neither line replaces the other — without the registration, injections elsewhere quietly get their own copies; without the bind, the facade has nothing to serve and fails loud. The facade never resolves at call time: resolution is async and belongs to boot.

Anything that runs after boot — every request, every command with an application tier — can then call `Cart.*` freely. Calling a facade *before* its bind fails loudly with `GlobalServiceNotBoundError`, whose message carries the boot hint you wrote into the slot.

## A singleton facade fronts one process-wide instance

The instance you bind in `boot()` is shared by every request for the lifetime of the process. The consequences:

- **Make the backing service a genuine singleton.** An unregistered concrete class resolves as *transient* — a fresh instance per `resolve()` call — so the facade's boot-resolved instance and anything resolved elsewhere silently diverge. Register the class with `container.singleton(...)` and the facade, constructor injection, and direct resolution all share one instance. Statelessness of the service's *own fields* is not enough to skip this: resolving pins the whole dependency graph, and state anywhere in it — an in-memory repository, a cache, a connection — splits between the facade's copy and everyone else's.
- **Never front a request-scoped service with a `GlobalServiceSlot` facade.** A singleton facade holds one instance for all requests, and the instance it is bound to in `boot()` is resolved outside any request, with no per-request store: the container builds the service once for that call, and every request then shares it — no error, just quietly wrong. When the backing state is genuinely per-request, use the request-scoped family instead: [Request-scoped facades](#request-scoped-facades). For small computed values, the [`Context`](./http/context.md) state map remains the simplest carrier.
- **Bind once, at boot — enforced while serving.** `bind()` belongs in the owning module's `boot()` hook and in tests; it is never a request-path operation. Once `run()` has the server accepting requests, every slot's write surface seals: `bind` and `reset` throw `SlotSealedError` until `shutdown()` settles, so a mid-serve swap is impossible rather than merely discouraged. Reads are unaffected — and the seal covers both facade families.

### Shared is not leaked — where state lives decides

A facade-backed singleton is shared by every concurrent request. Whether that sharing is safe comes down to where state lives:

- **State in fields is shared by everyone.** That is correct for *app-global* state — an in-memory store, a connection, resolved configuration. Every request sharing one database is what a database is.
- **State flowing through arguments and return values is per-call.** Two concurrent requests calling `Calendar.events()` never see each other's query objects or results — those live on each call's own stack.

The leak begins the moment *per-user or per-request* context lands in a singleton's fields: a `currentUser` property, an unkeyed results cache, a buffer that accumulates between calls. Keep that state out of anything slot-bound — it belongs on the `Context`, or on a request-scoped service that is constructor-injected per request and never facade-backed. The container refuses the most direct form of the leak, a singleton taking a request-scoped service while it is being built; see [Singletons and Request-Scoped Services](./service-container.md#singletons-and-request-scoped-services).

Beside the rule sit these concerns:

- **The session and the current user** are per-request state. `context.session` hands each request its own [session](../session/index.md), with the id of the user attached to it (`session.userId`), and nothing of it belongs in a singleton's fields: it reaches a singleton as a method argument read from `Context`, or lives on a request-scoped service behind a request-scoped facade. The signed-in user is `context.user`, which the web group loads for each request ([Protecting routes](../auth/protecting-routes.md)).
- **Concurrent writes to shared data** (two requests changing the same rows) are the database layer's to arbitrate rather than a facade's: [transactions](../database/transactions.md) and row locks, and a table's `versionColumn`, whose stale save is refused with `StaleEntityError` ([Optimistic locking](../database/orm/optimistic-locking.md)).

The database applies the rule to its own objects. Every row or entity the ORM hands out belongs to the request that loaded or made it: kept in a singleton's field or a cache and read by another request, it is refused with [`RequestOwnedObjectError`](../database/errors.md#requestownedobjecterror) before any value leaves it, so a shared cache never hands one request's row to the next. To hand data on, copy a row with `copyOf()` (from `voltis/database`) while the request runs, or map an entity to a DTO or a [resource](./http/resources.md). [Where state lives](../database/orm/where-state-lives.md) sets out the guarantee and its known limits.

## Request-scoped facades

Some services are honestly **per-request**, such as the current visit. Sharing one instance across concurrent requests would leak state between them — so these get the second facade family:

```bash
bun voltis create:facade Visit -m Calendar --request-scoped --helper
```

The generated file differs from the singleton family in these visible ways. Fully wired, it looks like this — modelled on the example-app's `Visit` facade over a per-request `CalendarVisit` service:

```ts
// Illustrative — modules/Calendar/Interface/Facades/Visit.ts after wiring
// up a userland CalendarVisit service with a token() method.
import { Lifetime, RequestScopedServiceSlot } from 'voltis/container';
import type { ServiceContainer, ServiceToken } from 'voltis/container';
import { CalendarVisit } from '@modules/Calendar/Application/Services/CalendarVisit';

export abstract class Visit
{
    public static readonly lifetime = Lifetime.REQUEST_SCOPED;

    private static readonly slot = RequestScopedServiceSlot.forFacade<CalendarVisit>({
        facadeName: 'Visit',
        module: 'Calendar',
        lifetime: Visit.lifetime,
    });

    public static bind(serviceToken: ServiceToken<CalendarVisit>, container: ServiceContainer): void
    {
        Visit.slot.bind(serviceToken, container);
    }

    public static async current(): Promise<CalendarVisit>
    {
        return Visit.slot.get();
    }

    public static async token(): Promise<string>
    {
        return (await Visit.current()).token();
    }

    public static reset(): void
    {
        Visit.slot.reset();
    }
}
```

- **The lifetime is declared on the class and validated.** `lifetime = Lifetime.REQUEST_SCOPED` is fed into `forFacade`, whose option type only admits the matching literal — a mismatched marker is a compile error, and a value forced past the types fails loud at class-definition time with `FacadeLifetimeMismatchError`. The declaration and the slot primitive can never drift apart.
- **`bind()` installs a recipe, not an instance.** There is no single instance to bind at boot — the slot stores *which token to resolve and which container to resolve it through*, and every read resolves per request. The recipe's token must be registered request-scoped (`container.requestScoped(...)` or `bindFactoryRequestScoped(...)`) — `bind` verifies this and throws `RequestScopedLifetimeMismatchError` at boot otherwise, because any other lifetime would silently hand out a fresh instance per call instead of one per request.
- **Reads are async.** `current()` and every delegating static return promises, because container resolution is async. Within one request the resolution is memoised: the first read constructs the instance, every later read — from middleware, the handler, or an exception handler — returns the same one.

**Do not read a request-scoped facade inside a factory.** A read is a fresh container resolution, so the container cannot see a dependency cycle that passes through it: instead of `Circular dependency detected`, the cycle overflows the stack or leaves the request hanging. Inside a factory, take dependencies with `context.resolve(...)` — see [What Cycle Detection Cannot See](./service-container.md#what-cycle-detection-cannot-see). This is a known limitation: detecting such a cycle is *Not yet implemented*.

Registration and binding live in the owning module, exactly like the singleton family but with the recipe shape:

```ts
// Illustrative — the two hooks in modules/Calendar/CalendarModule.ts.
public register(container: ServiceContainer): void
{
    container.requestScoped(CalendarVisit, CalendarVisit);
}

public override async boot(container: ServiceContainer): Promise<void>
{
    Visit.bind(CalendarVisit, container);
}
```

### The request scope

The per-request instance lives in the **request scope**: an ambient frame the HTTP kernel opens around every request dispatch, carrying that request's per-request instance store and its `Context`. The frame follows the request's async work automatically — middleware, route handlers (plain closures included — nothing threads a store into them), and every exception-handling layer all observe the same scope, so every read within one request lands on one instance.

Streamed responses extend the scope past the handler's return: the producer of `response.stream(...)` / `response.eventStream(...)` runs inside the request's own frame, and the store stays live until the stream settles — so `await Visit.current()` works mid-stream exactly as it does in the handler. See [Streaming — the request scope](./http/streaming.md#streamed-responses-and-the-request-scope).

The console channel has the same shape: one command invocation is the console channel's "request", with its own scope carrying the invocation's store and `CommandContext`. A request-scoped facade works identically inside a command handler. The one carve-out is long-running hosts: a command declaring `runsInRequestScope = false` (the framework's `serve` does — its handler deliberately never settles) runs with no scope at all, because a scope around a never-returning handler would stay active for the whole process. Inside a served process, each HTTP request still gets its own frame from the HTTP kernel.

A command called in-process — from an HTTP handler, another command or out-of-band work, through `app().callCommand(...)` — opens a frame of its own, with its own store, so its request-scoped services and its unit of work are its own. Its frame names its caller's as its `parentFrame`, because the command belongs to its caller's request: the state a whole request shares — the database's sticky read-your-writes flags, its refusal of a commit while a manual transaction is open on the commit's connection, and the objects the ORM hands out — spans the command and its caller ([The frame API](#the-frame-api) below; [Where state lives](../database/orm/where-state-lives.md) for the ORM's side). A command declaring `runsInRequestScope = false` stays frameless even when called in-process: it never reaches its caller's frame, though the objects its caller's ORM handed out stay usable in it ([`runOutside()`](#the-frame-api) below).

The job channel opens one frame per attempt at a job, with no parent, carrying the attempt's `JobContext`, so a request-scoped facade works inside a job as it does in a request ([Where jobs run](../queue/where-jobs-run.md)).

### The validity window — fail loud, never leak

A request-scoped read has three ways to be unavailable, and each fails loud with its own error rather than quietly resolving something shared:

- **No recipe bound** — `GlobalServiceNotBoundError`, exactly like an unbound singleton facade.
- **No active scope** — `NoActiveRequestScopeError`. Code running outside any request or command (module boot, a detached callback invoked later) has no per-request store to resolve against. The message names the read that was made and points to `container.runInScope(...)`, which is how out-of-band work opens its own scope — see below.
- **The scope has ended** — `RequestScopeEndedError`. The scope lives **exactly as long as the request**: a buffered response settles when the handler returns; a streamed response settles when the stream ends (its producer keeps a live scope for the stream's whole life — see [the request scope](#the-request-scope) above). Only work that outlives that settlement — a fire-and-forget continuation, a detached timer, code after the stream closed — still observes the frame with its store gone, and the read explains exactly that. Resolve services while the request is live and close over them.

`tryGet()` is the soft read: `null` in each of these cases, for callers that own the "not available" decision themselves.

### Out-of-band work: `container.runInScope()`

Scripts and warm-ups run outside any kernel-opened scope. `container.runInScope(work)` runs them in a request scope of their own, where request-scoped facades, request-scoped services and the database's repositories and unit of work behave as they do in a request:

```ts
// Illustrative — out-of-band work, such as a warm-up script. `container` is
// the app's ServiceContainer, for example app().container.
import { CalendarVisit } from '@modules/Calendar/Application/Services/CalendarVisit';
import { Visit } from '@modules/Calendar/Interface/Facades/Visit';

const visitToken = await container.runInScope(async (requestScopedInstanceStore) =>
{
    // Resolved through the scope's store: one instance for the whole scope.
    const visit = await container.resolve(CalendarVisit, requestScopedInstanceStore);

    // Facades, repositories and the unit of work read the scope itself.
    const sameVisit = await Visit.current();   // the same instance as visit

    return sameVisit.token();
});
```

- **`work` receives the scope's store.** `container.resolve(token, store)` takes the store explicitly, so resolve through it to give a request-scoped dependency one instance for the whole scope. A resolve inside `work` that reaches a request-scoped service with no store is refused, with `RequestScopedResolutionWithoutStoreError`. Code that reads the scope — request-scoped facades, repositories, the unit of work — needs nothing passed.
- **The scope ends when `work` settles.** `runInScope()` opens a fresh store and an `OUT_OF_BAND` frame with no parent, and once `work` settles it disposes the store: `completed` when `work` returns, and `failed` with reason `threw` when it throws, whose error then propagates unchanged. It resolves to what `work` returns.
- **Disposing the store runs the work that ends a scope**: the unit of work's request-end report, and the database's sweep of a manual transaction or a pooled stream left open. The report stays silent for a scope that failed.
- **It is always a request of its own.** Called while an HTTP request or a command runs, `work` still gets a frame with no parent, which shadows the caller's: it shares none of the caller's scope state — its request-scoped services, its unit of work, its sticky read-your-writes flags — and it never ends with the caller. The ORM's objects stay with the request that made them: each side refuses the other's. A database transaction it is called inside still holds, being async context rather than scope state: work started inside `transactional()` runs in that transaction. Left running once that transaction has begun to settle, such work can no longer stage, queue a callback or commit through it, nor have the rows of a repository read tracked ([`TransactionSettledError`](../database/errors.md#transactionsettlederror), [The unit of work — Work a settled transaction left running](../database/orm/unit-of-work.md#work-a-settled-transaction-left-running)), so await it inside the transaction, or start it outside one. What that means for the ORM's objects is on [Where state lives](../database/orm/where-state-lives.md).
- **A disposed container refuses it**, with `ContainerDisposedError`, before `work` runs — once the application has shut down:

```
Cannot open a request scope on a disposed service container — the application has shut down and its service instances have been released.
```

`RequestScope.run(frame, callback)`, from `voltis/container`, stays the low-level primitive the kernels open their frames with, and the one the [testing recipe below](#testing) uses. The caller builds the frame and owns its store, and `run()` disposes nothing: until the caller disposes the store, the frame's scope never ends — no request-end report, no sweep of what was left open — and work started inside it still finds a live scope after `run()` returns. Out-of-band work uses `runInScope()`, which does both for you.

Pick the channel by who is opening the frame: **`OUT_OF_BAND`** for real work outside any kernel — scripts, warm-ups — which is the channel `runInScope()` opens, and **`TEST`** strictly for frames test code opens with `RequestScope.run(...)` (as in the [testing recipe below](#testing)). The two exist separately because consumers narrow behaviour on the channel string, and production work identifying as a test would misdirect any channel-conditional logic or diagnostics. `HTTP`, `CONSOLE` and `JOB` are the kernels' own.

### How a scope ended — `ScopeOutcome`

Disposing a store tells its disposal listeners how the scope ended, as a `ScopeOutcome` (a type exported from `voltis/container`): completed, or failed with a reason that says why, never what was thrown. The unit of work reads it to stay silent about a scope that failed. The reasons, and where each kernel disposes its store, are on [Request lifecycle — How a scope ends](../architecture/request-lifecycle.md#how-a-scope-ends--scopeoutcome).

### The frame API

A frame (`RequestScopeFrame`) carries the scope's store, its `channel`, its `channelContext`, and its `parentFrame`. `RequestScope` reads frames for code that needs more than a facade read:

| Member | What it gives you |
| --- | --- |
| `RequestScope.currentFrame()` | The frame this code inherited, or `null` — a raw read that still returns a frame whose scope has ended. |
| `RequestScope.hasActiveFrame()` | Whether this code runs inside a **live** scope: a frame is present and its store has not been disposed. |
| `RequestScope.requireFrame()` | The inherited frame, throwing `NoActiveRequestScopeError` when there is none. |
| `frame.parentFrame` | The frame current where a command was called in-process — an HTTP handler's, another command's, out-of-band work's — and `null` for every frame that starts a request of its own: an HTTP request, a command run from the command line, an attempt at a job, the frame `runInScope()` opens. |
| `RequestScope.liveFrameChain()` | The live frames this code runs within, innermost first: the current frame, then each `parentFrame`, stopping before the first whose scope has ended. Empty outside a live scope. |
| `RequestScope.outermostLiveFrame()` | The chain's last frame — the request the current frame belongs to, as far as it still runs — or `null`. |
| `RequestScope.runOutside(callback)` | Runs `callback` with no frame, though its caller runs in one: request-scoped facade reads and `requireFrame()` fail inside it, and staging is refused as outside any scope. A transaction it is called inside still holds. |
| `RequestScope.frameLeftByRunOutside()` | The frame `runOutside()` was called from, for code running frameless inside it; `null` inside a frame, and for code no request started. |

For a command called in-process from an HTTP handler, `liveFrameChain()` is the command's frame and then the handler's, while the handler's scope lasts. The database reads the chain for the state a request shares: its sticky read-your-writes flags live on the outermost live frame, and a commit is refused while a manual transaction is open on its connection in any frame of the chain. `runOutside()` is how the console kernel runs a `runsInRequestScope = false` command called in-process, and it resolves such a command's dependencies with no store, so a request-scoped one is built afresh at each resolution. Work `runOutside()` runs is still its caller's request's own, so the objects that request's ORM handed out stay usable inside it, and no other request's are.

A frame built by hand for `RequestScope.run(...)` must pass `parentFrame` — `null` unless it really is opened inside another frame of the same request.

Branch on `hasActiveFrame()`, and inspect with `currentFrame()`: async work that outlives its settled request still sees, through `currentFrame()`, where it came from.

### Hybrid facades — a singleton that consults the scope

The two families compose, and the framework's own `DB` facade is the shipped example: its connection pools are honestly process-wide (singleton), while its [sticky read-your-writes](../database/read-write-splitting.md#sticky-read-your-writes) state is per-request — so the singleton facade's *implementation* consults the scope and behaves per-request only when a live one is active:

```ts
// Illustrative — inside a singleton-backed service that adapts to the
// active request when one exists.
import { RequestScope, RequestScopeChannel } from 'voltis/container';
import type { Context } from 'voltis/http';

if (RequestScope.hasActiveFrame())
{
    const frame = RequestScope.requireFrame();

    if (frame.channel === RequestScopeChannel.HTTP)
    {
        const context = frame.channelContext as Context;
        // Per-request behaviour: read request facts, stash results on
        // context.state, resolve request-scoped collaborators through
        // frame.requestScopedInstanceStore.
    }
}
```

`hasActiveFrame()` is the load-bearing guard: it is `false` both outside any scope *and* inside a frame whose request has already settled (a continuation outliving its request), so the hybrid never touches a disposed store.

Narrow `channelContext` by checking `frame.channel` first and casting — `RequestScopeChannel.HTTP` means the HTTP `Context`, `RequestScopeChannel.CONSOLE` the console `CommandContext`. Never narrow with `instanceof`: production bundles can carry more than one physical copy of a class, so class identity is not a reliable discriminant — the channel string is.

## The slot behind it

`GlobalServiceSlot` (exported from `voltis/container`) is the storage primitive both the framework's accessors and your facades use:

| Method | Behaviour |
| --- | --- |
| `bind(service)` | Installs the service; rebinding replaces it. A `null`/`undefined` forced past the types throws `NullServiceBindError`; sealed while serving (`SlotSealedError`). |
| `get()` | Returns the bound service, or throws `GlobalServiceNotBoundError` — the message joins your `serviceLabel` and `bootHint`. |
| `tryGet()` | Returns the service or `null`, for callers that own the "not bound yet" decision. |
| `isBound()` | Whether anything is bound. |
| `reset()` | Clears the slot entirely; sealed while serving (`SlotSealedError`). |

Request-scoped facades use the sibling primitive, **`RequestScopedServiceSlot`** (also exported from `voltis/container`), whose bound value is the recipe rather than an instance:

| Method | Behaviour |
| --- | --- |
| `bind(token, container)` | Installs the recipe. Fails loud at bind time when the token's registration is not request-scoped (`RequestScopedLifetimeMismatchError`); nullish arguments forced past the types throw `NullServiceBindError`; sealed while serving (`SlotSealedError`). |
| `get()` | Async — resolves the token through the active scope's per-request store. Throws `GlobalServiceNotBoundError` (no recipe), `NoActiveRequestScopeError` (no scope), or `RequestScopeEndedError` (the request already settled). |
| `tryGet()` | Async — the instance, or `null` across all three unavailability modes. |
| `isBound()` | Whether a recipe is installed — bind-state, deliberately independent of whether a scope is active. |
| `reset()` | Clears the recipe; sealed while serving (`SlotSealedError`). |

Both primitives construct facade slots through **`forFacade({ facadeName, module, lifetime? })`**, which derives the raw constructor's three options — the `slotKey` (`app.facades.<module>.<facade>`), the `serviceLabel` (`<FacadeName>.*`), and the standard boot hint — from the two names. One facade name owns one slot key **and one lifetime**: every slot box is stamped with its kind, and giving the same name to both primitives fails loud with `SlotKindCollisionError` on the first access from either side — never a degraded read across the two box shapes. A name with no alphanumeric characters throws `InvalidFacadeSlotNameError`, naming the offending field and echoing its value; a `lifetime` marker that does not match the primitive (each accepts only its own — `Lifetime.SINGLETON` for `GlobalServiceSlot`, `Lifetime.REQUEST_SCOPED` for `RequestScopedServiceSlot`) throws `FacadeLifetimeMismatchError`. The raw `new GlobalServiceSlot({ slotKey, serviceLabel, bootHint })` form (and its request-scoped counterpart) stays available when you need a bespoke key or message.

Either way, every option string is an explicit literal — never derive one from `SomeClass.name`, which minified production builds mangle.

`ServiceType` is constrained non-nullable (`extends {}`): a nullable service type is rejected at compile time, and `bind(null)` / `bind(undefined)` fails loud at runtime — `null` stays reserved as the slot's internal unbound sentinel, so the freshly generated facade's `object` placeholder alias satisfies the constraint until you swap in the real service type. The serve-time write seal is one process-wide flag shared by both slot kinds.

## Testing

Facades make test doubles one line: `bind` a stub, and `reset` the slot between tests so nothing leaks.

```ts
// Illustrative — a bun test using a stubbed backing service.
import { afterEach, expect, test } from 'bun:test';

afterEach(() => {
    Cart.reset();
});

test('checkout totals the cart', async () => {
    Cart.bind(new FakeCartService({ total: 42 }));

    expect(await Cart.total()).toBe(42);
});
```

The generated facade ships all three: `bind()` for stubbing, `reset()` for teardown, and `current()` for asserting against the bound service directly. While an app is *serving*, slots are sealed — stub before `run()` or after `shutdown()` settles; plain unit tests never serve, so they are unaffected.

Request-scoped facades are stubbed differently, because their `bind` takes a **recipe** (token + container), not an instance. Stubbing means registering the fake *request-scoped on a container*, binding the facade to that token, and opening a scope around the assertion with `RequestScope.run(...)` and the `TEST` channel ([the low-level primitive above](#out-of-band-work-containerruninscope)) — a read outside one failing loud is the contract, not a test problem. The frame is opened by hand, so nothing disposes its store and its scope's end work never runs, which a facade assertion does not need:

```ts
// Illustrative — stubbing a request-scoped facade. `container` is the
// app's ServiceContainer (or a fresh one built for the test); FakeVisit
// stands in for the real CalendarVisit.
import { afterEach, expect, test } from 'bun:test';
import { RequestScope, RequestScopeChannel } from 'voltis/container';

afterEach(() => {
    Visit.reset();
});

test('the visit token is stable within one scope', async () => {
    // 1. Register the FAKE under the real token, request-scoped — bind()
    //    verifies the lifetime and throws RequestScopedLifetimeMismatchError
    //    for anything else, so a plain instance cannot be forced in.
    container.requestScoped(CalendarVisit, FakeVisit);

    // 2. Bind the recipe: the token and the container to resolve it through.
    Visit.bind(CalendarVisit, container);

    // 3. Open a scope around the assertion — reads resolve through its store.
    await RequestScope.run(
        {
            requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
            channel: RequestScopeChannel.TEST,
            channelContext: {},
            parentFrame: null,
        },
        async () => {
            expect(await Visit.token()).toBe(await Visit.token());
        }
    );
});
```

---

## Related

- [Service Container](./service-container.md) — the first-class wiring path facades complement, and the lifetime semantics both facade families rest on.
- [Request lifecycle](../architecture/request-lifecycle.md) — where the kernel opens the request scope around each dispatch, and when it ends.
- [Where state lives](../database/orm/where-state-lives.md) — the database's side of *Shared is not leaked*: request-owned objects, caches, `runInScope()` work and in-process commands.
- [Console commands](../console/commands.md) — calling a command in-process, and `runsInRequestScope`.
- [Modules](./modules.md) — the `register()` / `boot()` hooks and where `Interface/Facades/` sits in the module layout.
- [Module structure](../architecture/module-structure.md) — the module tree, with `Interface/Facades/` in its layer, and what each layer may import.
- [Generators](../console/generators.md) — `create:facade` alongside the other `create:*` scaffolding commands.
- [Password hashing](../hashing/passwords.md) — the `Hash` facade in depth, the pattern singleton facades mirror.
- [The Lockbox facade](../encryption/lockbox.md) — the richest built-in facade surface.
- [Clock and testing](../datetime/clock-and-testing.md) — the `Clock` facade's freeze / travel / restore story.
- [Queueing](../queue/queueing.md) — the `Queue` facade and `queue()` helper beside `this.queue()` and an injected `QueueManager`.
- [Sending mail](../mail/sending-mail.md) — the `Mail` facade and `mail()` helper beside an injected `MailManager`, and which layer uses which.

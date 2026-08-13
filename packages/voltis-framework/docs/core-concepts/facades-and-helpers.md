# Facades & App-Level Helpers

Voltis ships a small family of global access surfaces: **app-level helpers** — plain functions like `config()`, `log()`, and `app()` — and **static facades** — classes of static methods like `Hash`, `Lockbox`, and `Clock`. Both hand you a framework service without wiring it through the container, and both sit on the same mechanism underneath: a global slot bound once at boot.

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
| `v` | `voltis/validation` | The schema-building namespace — `v.string()`, `v.schema({ ... })`, … |

A facade and its helper twin are two spellings of the same access: `Hash.make(input)` and `hash().make(input)` reach the same object. Pick whichever reads better at the call site — the framework pairs them deliberately (`Hash` ↔ `hash()`, `Lockbox` ↔ `lockbox()`, `Clock` ↔ `clock()`).

## When to use one

Constructor injection stays the first-class way to depend on a service — a controller or service class that needs the `HashManager` should declare it as a constructor parameter and let the container provide it. Facades and helpers exist for the places that *have no constructor to inject into*:

- route closures and plain-function handlers,
- static methods and value objects nothing wired ever constructs,
- config files, small scripts, and glue code.

```ts
// Illustrative — a plain-function route handler has no constructor,
// so the facade is the natural access path.
router.post('/login', async (context) => {
    const { password } = await context.request.json<{ password: string }>();
    const valid = await Hash.verify(password, storedHash);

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
| `--force` | Overwrite an existing file. |

The generated file is a slot-backed abstract class with a TODO service alias. Two steps make it live — replace the alias with your real service import, then bind the service in your module's `boot()` hook. Fully wired, a facade looks like this:

```ts
// Illustrative — modules/Billing/Interface/Facades/Cart.ts after wiring
// up a userland CartService with a total() method.
import { GlobalServiceSlot } from 'voltis/container';
import { CartService } from '@modules/Billing/Domain/Services/CartService';

export abstract class Cart
{
    public static readonly displayName: string = 'Cart';

    // forFacade derives the slot key (app.facades.billing.cart), the
    // service label (Cart.*), and the standard bind-it-in-boot message
    // from these two names — the only wiring detail you write.
    private static readonly slot = GlobalServiceSlot.forFacade<CartService>({
        facadeName: 'Cart',
        module: 'Billing',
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

public static async eventsBetween(fromDate: Date, toDate: Date): Promise<CalendarEventDTO[]>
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
        // Interface-to-concrete bindings only.
    }

    public async boot(container: ServiceContainer): Promise<void>
    {
        Cart.bind(await container.resolve(CartService));
    }
}
```

In plain terms, the two lines do two different jobs. `container.singleton(...)` in `register()` says *"exactly one instance exists, and the container builds it"* — but it hands the facade nothing. `Cart.bind(await container.resolve(...))` in `boot()` *connects the facade to that instance*: fetched from the container once, before the first request, and served from the slot on every call after that. Neither line replaces the other — without the registration, injections elsewhere quietly get their own copies; without the bind, the facade has nothing to serve and fails loud. The facade never resolves at call time: resolution is async and belongs to boot.

Anything that runs after boot — every request, every command with an application tier — can then call `Cart.*` freely. Calling a facade *before* its bind fails loudly with `GlobalServiceNotBoundError`, whose message carries the boot hint you wrote into the slot.

## Facades front process-wide singletons only

The instance you bind in `boot()` is shared by every request for the lifetime of the process. Two consequences:

- **Make the backing service a genuine singleton.** An unregistered concrete class resolves as *transient* — a fresh instance per `resolve()` call — so the facade's boot-resolved instance and anything resolved elsewhere silently diverge. Register the class with `container.singleton(...)` and the facade, constructor injection, and direct resolution all share one instance. Statelessness of the service's *own fields* is not enough to skip this: resolving pins the whole dependency graph, and state anywhere in it — an in-memory repository, a cache, a connection — splits between the facade's copy and everyone else's.
- **Never front a request-scoped service.** A facade holds one instance for all requests, and resolving a request-scoped binding outside a request silently degrades it to per-call construction — no error, just quietly wrong. Per-request state belongs on the [`Context`](./http/context.md), not behind a facade. See [service lifetimes](./service-container.md#containerrequestscoped--request-scoped).
- **Bind once, at boot — enforced while serving.** `bind()` belongs in the owning module's `boot()` hook and in tests; it is never a request-path operation. Once `run()` has the server accepting requests, every slot's write surface seals: `bind` and `reset` throw `SlotSealedError` until `shutdown()` settles, so a mid-serve swap is impossible rather than merely discouraged. Reads are unaffected.

### Shared is not leaked — where state lives decides

A facade-backed singleton is shared by every concurrent request. Whether that sharing is safe comes down to where state lives:

- **State in fields is shared by everyone.** That is correct for *app-global* state — an in-memory store, a connection, resolved configuration. Every request sharing one database is what a database is.
- **State flowing through arguments and return values is per-call.** Two concurrent requests calling `Calendar.events()` never see each other's query objects or results — those live on each call's own stack.

The leak begins the moment *per-user or per-request* context lands in a singleton's fields: a `currentUser` property, an unkeyed results cache, a buffer that accumulates between calls. Keep that state out of anything slot-bound — it belongs on the `Context`, or on a request-scoped service that is constructor-injected per request and never facade-backed.

Looking ahead, two concerns to hold onto as the framework grows:

- **Session and authentication** (future modules) will carry the current user's identity *into* singletons as method arguments read from `Context`, or on request-scoped services — the singleton-only rule exists precisely so neither is ever put behind a facade.
- **Concurrent mutation of shared app-global state** (two requests racing writes on one store) is a data-integrity question for the database layer's transactions rather than a facade question — but worth remembering when an in-memory store graduates to real persistence.

## The slot behind it

`GlobalServiceSlot` (exported from `voltis/container`) is the storage primitive both the framework's accessors and your facades use:

| Method | Behaviour |
| --- | --- |
| `bind(service)` | Installs the service; rebinding replaces it. A `null`/`undefined` forced past the types throws `NullServiceBindError`; sealed while serving (`SlotSealedError`). |
| `get()` | Returns the bound service, or throws `GlobalServiceNotBoundError` — the message joins your `serviceLabel` and `bootHint`. |
| `tryGet()` | Returns the service or `null`, for callers that own the "not bound yet" decision. |
| `isBound()` | Whether anything is bound. |
| `reset()` | Clears the slot entirely; sealed while serving (`SlotSealedError`). |

Facades construct theirs through **`GlobalServiceSlot.forFacade({ facadeName, module })`**, which derives the raw constructor's three options — the `slotKey` (`app.facades.<module>.<facade>`), the `serviceLabel` (`<FacadeName>.*`), and the standard boot hint — from the two names. A name with no alphanumeric characters throws `InvalidFacadeSlotNameError`, naming the offending field and echoing its value. The raw `new GlobalServiceSlot({ slotKey, serviceLabel, bootHint })` form stays available when you need a bespoke key or message.

Either way, every option string is an explicit literal — never derive one from `SomeClass.name`, which minified production builds mangle.

`ServiceType` is constrained non-nullable (`extends {}`): a nullable service type is rejected at compile time, and `bind(null)` / `bind(undefined)` fails loud at runtime — `null` stays reserved as the slot's internal unbound sentinel, so the freshly generated facade's `object` placeholder alias satisfies the constraint until you swap in the real service type.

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

---

## Related

- [Service Container](./service-container.md) — the first-class wiring path facades complement, and the lifetime semantics the singleton-only rule rests on.
- [Modules](./modules.md) — the `register()` / `boot()` hooks and where `Interface/Facades/` sits in the module layout.
- [Generators](../console/generators.md) — `create:facade` alongside the other `create:*` scaffolding commands.
- [Password hashing](../hashing/passwords.md) — the `Hash` facade in depth, the pattern yours mirror.
- [The Lockbox facade](../encryption/lockbox.md) — the richest built-in facade surface.
- [Clock and testing](../datetime/clock-and-testing.md) — the `Clock` facade's freeze / travel / restore story.

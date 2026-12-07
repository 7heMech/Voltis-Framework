# Voltis Facades & App-Level Helpers

Voltis exposes a small set of global access surfaces — `config()`, `log()`, `hash()`, `Hash.*`, `Lockbox.*`, `Clock.*`, `DB.*`, `db()`, `Events.*`, `events()`, `Queue.*`, `queue()`, `Mail.*`, `mail()`, `Auth.*`, `auth()`, `Passwords.*`, `passwords()`, `EmailVerification.*`, `emailVerification()`, `MagicLinks.*`, `magicLinks()` — for consumers with no DI wiring path. This rule defines their **anatomy**: the three layers, the naming, the slot contract, and the duties that come with adding one.

**Whether a global may exist at all is decided elsewhere.** The global-accessor litmus test under *Hard rules* in [`voltis-di-system.md`](./voltis-di-system.md) owns that decision (*"if I deleted the global, could the consumer still get the dependency?"*). This rule applies only after a global has passed it.

## The three layers

Every global access surface is built from up to three pieces:

1. **The global slot** (always) — `Global<X>Accessor.ts`, a thin exported-function wrapper over a module-private `GlobalServiceSlot` (`Container/GlobalSlots/GlobalServiceSlot.ts`) by default; see *The slot is the default, not a mandate* below for when hand-rolling is the right call. New accessors live in `<Module>/Internal/`; `Config/GlobalConfigAccessor.ts`, `Logging/GlobalLoggerAccessor.ts`, and `System/GlobalApplicationAccessor.ts` keep their historical module-root placement.
2. **A helper function** (usually) — one camelCase function per file in `<Module>/Helpers/`, exported deliberately from the module's `main.ts` (`hash()`, `log()`, `app()`, `lockbox()`, `config()`).
3. **A static facade** (when it earns it) — a suffix-less PascalCase `abstract class` of hand-typed static methods (`Hash`, `Lockbox`, `Clock`), each delegating **per call** to the slot's getter (never caching the service), with `public static readonly displayName`, a `bind(...)` for boot and test stubbing, and a `current()` escape hatch.

The canonical trio to copy: `Hashing/Internal/GlobalHashManagerAccessor.ts` → `Hashing/Helpers/hash.ts` → `Hashing/Hash.ts`.

## Naming

- Helper functions: short camelCase nouns matching the facade or service (`hash()` ↔ `Hash`, `lockbox()` ↔ `Lockbox`); one function per lowercase file (`Helpers/hash.ts`).
- Facades: the service's short name, **no `Facade` suffix** — `Hash`, never `HashFacade`.
- Accessor functions: `setGlobal<X>`, `getGlobal<X>`, `hasGlobal<X>`, `resetGlobal<X>`.
- Slot keys: `"voltis.framework.<AccessorFileName>.slot"` — an explicit string literal, never derived from `.name` or anything else a minifier can mangle.

## The slot contract (`GlobalServiceSlot`)

- State lives on `globalThis` under `Symbol.for(slotKey)`. The cross-bundle rationale (the framework bundle and a dynamically-imported workspace copy must observe one binding) is documented ONCE, on `GlobalServiceSlot` itself — reference it from accessor docblocks, never repeat it.
- `get()` fails loud with `GlobalServiceNotBoundError`; the message is `serviceLabel + " " + bootHint`, both explicit literals naming the consumer-facing surface and its boot precondition. Framework accessors write all three options by hand (their messages are bespoke); userland facades use `GlobalServiceSlot.forFacade({ facadeName, module })`, which derives the key, label, and standard hint from the two names.
- `tryGet()` is for consumers that own the "not bound yet" decision themselves (the Validation registry/resolver precedent) — never a way to soften a failure that should be loud.
- `reset()` deletes the `globalThis` key. **Every new framework slot registers its reset in `Testing/Internal/System/FrameworkGlobalsReset.ts` in the same change** — that file is the ONE boot-isolation sweep, and a slot missing from it leaks state across test files.

## Dual-surface guarantee

A facade-backed service is ALWAYS also container-registered (`registerFramework*` with an explicit `typeName`), and both surfaces share the same instance — `Hash.make(...)` and a constructor-injected `HashManager` hit the same object. Publish the slot before the container registration inside `register()` (see the `register()` step list in [`voltis-module-pattern.md`](./voltis-module-pattern.md)) so later modules can use the facade without a container round-trip.

## Pairing convention

A facade implies a helper twin (`Hash` ⇒ `hash()`, `Lockbox` ⇒ `lockbox()`, `Clock` ⇒ `clock()`) so both call shapes exist; callers pick whichever reads better at the call site. A request-scoped facade's helper twin is async, matching its facade's read surface (`Visit` ⇒ `visit(): Promise<…>`). A helper does NOT imply a facade — `log()`, `app()`, and `config()` stand alone, and they grow a facade only if the static-class form genuinely reads better for their API. Do not retrofit facades onto existing helpers without that justification.

## Two facade lifetimes — singleton slots and request-scoped recipe slots

`GlobalServiceSlot` facades front **process-wide singletons** — never request-scoped services: a slot-bound instance is shared by every concurrent request, and resolving a request-scoped binding without a request store silently degrades it to per-call construction. When the backing state is genuinely per-request, use the second family: **`RequestScopedServiceSlot`** (sibling file in `Container/GlobalSlots/`; scaffolded by `create:facade --request-scoped`). Its deltas from the singleton anatomy:

- **It binds a RECIPE, not an instance** — `bind(token, container)` — and `get()` is async, resolving per call through the ambient request scope: `RequestScope` (`Container/RequestScope/`), the AsyncLocalStorage frame each kernel opens around one HTTP request, console command invocation or job attempt, carrying that invocation's `RequestScopedInstanceStore` and channel context (`Context` / `CommandContext` / `JobContext`). Long-running commands opt out with `runsInRequestScope = false` (`serve` declares it — a scope around a never-settling handler would stay active for the whole process), running frameless instead.
- **The lifetime marker is validated.** Generated facades declare `public static readonly lifetime = Lifetime.…` and pass it into `forFacade`; each primitive's option type admits only its own literal (`Lifetime.SINGLETON` / `Lifetime.REQUEST_SCOPED`), and a value forced past the types throws `FacadeLifetimeMismatchError` at class-definition time.
- **`bind` guards the registration**: `container.findRegisteredLifetime(token)` must report `REQUEST_SCOPED` or bind throws `RequestScopedLifetimeMismatchError` at boot — the resolver only memoises request-scoped registrations in the per-request store, so any other lifetime would silently construct per call.
- **Reads fail loud in three distinct modes**: unbound recipe (`GlobalServiceNotBoundError`), no active frame (`NoActiveRequestScopeError`), and a frame whose store is disposed (`RequestScopeEndedError` — the scope settles WITH the request: at handler return for buffered responses, at stream settlement for streamed ones. A streaming producer is first-class, never second: `StreamedResponseBody` captures the arm-time frame and re-enters it around the producer's lazy start, and the kernel hands store disposal to `streamedBodyEngine.onRequestSettled(...)`, so per-request teardown registered on the store with `onDispose(...)` — the Database module's sweep of a leaked manual transaction or stream, and the unit of work's request-end report — runs when a streamed request settles, not at handler return). `tryGet()` is the soft null read across all three.
- **One facade name owns one slot key AND one lifetime** (`app.facades.<module>.<facade>`): every box is stamped with its slot kind, and a name backing both primitives fails loud with `SlotKindCollisionError` on first access from either side. **Both slot kinds share the one serve-time write seal** owned by `GlobalServiceSlot.sealBinds()` — `Application.run()`, `shutdown()`, and `FrameworkGlobalsReset` need no slot-kind awareness.
- **`RequestScope` itself has NO `FrameworkGlobalsReset` entry — deliberate,** and neither has the logger's `RequestLogFrame` (`Logging/Internal/`), for the same reason. Each `globalThis` box holds only an AsyncLocalStorage instance, no binding state; outside a frame it reads empty and frames die with their async graphs. Documented in each header; do not "fix" either into the sweep.
- **Hybrid facades are first-class**: a singleton facade whose implementation guards on `RequestScope.hasActiveFrame()` — true only for a LIVE scope (frame present, store undisposed) — then reads the frame (narrowing `channelContext` by the `channel` string, never `instanceof` — class identity diverges across bundle copies) behaves per-request only when a scope is active — the shipped shape of the `DB` facade: process-wide connection pools with per-request sticky read-your-writes state resolved through the frame's store. `currentFrame()` stays a raw read that still returns an ended scope's frame.

`bind()` runs once from the owning module's `boot()` (or `register()` for framework accessors); rebinding is for tests only and never on a request path — enforced mechanically: `Application.run()` seals every slot's write surface once the server accepts requests (`bind`/`reset` throw `SlotSealedError`), `shutdown()`'s settle reopens it, and `FrameworkGlobalsReset` unseals FIRST so an abandoned served app can never wedge the test sweep. Shared is not leaked, but only while state stays in the right place: app-global state in a singleton's fields is fine (a store is a store); per-user or per-request context in a singleton-slot-bound service's fields is the leak — it travels on request-scoped services (recipe-slot facade-backed or constructor-injected), as method arguments read from `Context`, or on the `Context` / `CommandContext` state maps. An object the ORM hands out inside a request is that request's own, so a row cached in a singleton is refused in every later request (`RequestOwnedObjectError`: `other-request` while its own request runs, `request-ended` after it); an object made outside any request — a row read at boot, an entity built in `boot()` — is plain, and every request that reaches it shares it and can change it. Neither belongs in a singleton: cache a copy instead — `copyOf()` of a row, a value or a DTO for an entity, which `copyOf()` refuses (`UncopyableEntityError`). Out-of-band work — a script, a warm-up — runs through `container.runInScope(work)`, which opens an `OUT_OF_BAND` frame with no parent (a request of its own, even when called mid-request) around `work` and disposes its store with the outcome, `completed` or `failed` (`threw`), which is what runs the request-end work hooked to the store. `RequestScope.run(...)` is the low-level primitive the kernels and tests open frames with: its caller builds the frame and disposes the store, and channel `TEST` is strictly for test code.

## A `Helpers/` directory does not mean "global helper"

Most `Helpers/` directories hold internal pure functions (`Http/Cors/Helpers/`, `Http/Routing/Helpers/`, `Validation/Helpers/messageFormatter.ts`, `Validation/Helpers/wildcardMatcher.ts`, …) that are never exported from a `main.ts`. The slot-wired helper family is deliberately small; a new file in `Helpers/` is not implicitly userland API — the public-API export discipline in [`voltis-module-pattern.md`](./voltis-module-pattern.md) still applies.

## The slot is the default, not a mandate

`GlobalServiceSlot` is the default backing for every new accessor because its contract fits the overwhelmingly common case: **one nullable service, rebindable, fail-loud `get()`, reset-deletes-the-key, shared across bundle copies.** When the state a module needs genuinely contradicts a clause of that contract — a multi-field lifecycle, a reset that must preserve part of the state, write-once semantics, deliberately per-copy storage, a lazy default instead of fail-loud — **hand-roll the accessor instead**. Never bolt a single-consumer option onto the primitive to absorb an outlier: a bespoke file with a stated reason is cheaper and clearer than another mode on the shared class.

A hand-rolled accessor still conforms to everything else in this rule: Symbol-keyed `globalThis` storage wherever cross-copy sharing applies, an exported reset registered in `FrameworkGlobalsReset`, a header docblock naming the clause of the slot contract it departs from and why — so nobody "fixes" it onto the slot later — and the `Global<X>Accessor.ts` naming and placement, with one named carve-out: `System/CompiledArtefacts.ts` keeps its non-accessor filename because it is build-artefact installation state rather than a service accessor, and renaming it to the accessor family would suggest otherwise.

### The current conforming exceptions — do not "fix" these onto the slot

Three accessors stay hand-rolled, each for a stated reason (documented in their headers):

- `Config/GlobalConfigAccessor.ts` — three values plus a loading-phase flag whose lifecycle is one unit; a single multi-field box models that more honestly than three coupled slots.
- `DateTime/Internal/GlobalClockAccessor.ts` — a bound clock plus two self-registering factories, lazy memoisation, and a reset that deliberately preserves the factories.
- `System/CompiledArtefacts.ts` — deliberately module-scoped and write-once; cross-copy sharing and rebindability would weaken its guarantees.

Also, not every `Global*` class is a slot: `Http/ExceptionHandling/GlobalExceptionResolver` ("global" as in the app-global handler layer) and `Console`'s `GlobalFlagExtractor` / `GlobalOptionDefinitions` ("global" as in global CLI flags) are ordinary classes with no global state.

## Related

- [`voltis-di-system.md`](./voltis-di-system.md) — the litmus test for whether a global may exist at all.
- [`voltis-module-pattern.md`](./voltis-module-pattern.md) — where slot publication sits in the `register()` workflow.
- [`voltis-userland-app-structure.md`](./voltis-userland-app-structure.md) — the userland facade story: `Interface/Facades/`, the `create:facade` generator, and the boot-binding convention.
- `packages/voltis-framework/docs/architecture/dependency-injection.md` — the contributor-facing write-up of the escape hatch beside the four resolution paths.
- `packages/voltis-framework/docs/core-concepts/facades-and-helpers.md` — the userland-facing page: built-in inventory, `create:facade` (both lifetimes), and the two facade families.
- `packages/voltis-framework/docs/database/orm/where-state-lives.md` — what the ORM keeps per request scope and process-wide, request-owned objects, and out-of-band work through `container.runInScope()`.

# Voltis coupling surfaces — the map

Traps in the framework that have caught implementation plans before: places where two pieces must change together and nothing says so, tests that scan or pin more than their names suggest, and costs one channel pays for another's work. Each entry says what the surface is, where it lives, what to check, and why it bites.

**Read *Cross-cutting*, and the sections for the areas a plan touches** — not the whole file. It is where to start looking, never where to stop. The rule files and the module `CLAUDE.md` files come first, and nothing here repeats them.

**Re-verify an entry against live source before relying on it.** Files move and behaviour changes, and an entry applied without checking is worse than none.

## Keeping this map true

- **Prune on use.** A review that relies on an entry and finds it false, fixed, or stated by a rule file or a module `CLAUDE.md` corrects it or deletes it in the same pass. Deleting needs no one's permission; the review's report counts it.
- **Add only when all of these hold:** no rule file or module `CLAUDE.md` states it; no gate catches it by name (a pin test that fails loudly and names itself does not qualify); no plan in progress or ticket will fix it; and it caught a real plan. The review's report says so in one line.
- **Never record what a plan will fix.** That is a step of the plan, and the entry would be false the day the step lands.
- **Shape:** under its area's section, a title that states the fact, then what it is and where it lives, what to check, and why it bites, in a few plain sentences. Name files and symbols, never line numbers or other entries' numbers.

**Sections:** [Cross-cutting: boot, wiring and lifecycle](#cross-cutting-boot-wiring-and-lifecycle) · [Tests, fixtures and CI](#tests-fixtures-and-ci) · [The example app, the template and the build](#the-example-app-the-template-and-the-build) · [Documentation](#documentation) · [Http](#http) · [Console](#console) · [Validation](#validation) · [Domain and Application](#domain-and-application) · [Database](#database) · [Events, Queue and Job](#events-queue-and-job) · [Session](#session)

---

## Cross-cutting: boot, wiring and lifecycle

Read this section for every plan.

### The framework-module array and its order pins

`src/modules/System/FrameworkModules.ts` — register/boot run forward, `shutdown()` runs in REVERSE array order, so array position IS teardown semantics (the TODO comments encode intended ordering, e.g. Queue drains before Database closes). **`System/tests/Integration/ShutdownLifecycle.test.ts` pins the reverse pass's endpoints by class identity, and its test titles/rationale comments name specific modules** — adding, removing, or reordering a module breaks the pin and falsifies the prose. Check: the pinned assertions, the test *titles*, and every comment counting modules or naming "first"/"last". `System/tests/Unit/FrameworkModulesOrder.test.ts` also pins Queue as the last entry with Database before it, and requires every `*FrameworkModule.ts` in the tree to be in the array, so a new module goes before Database, whatever a TODO in the array suggests, and joins the array in the same change.

### Reserved logging channels + the coverage scanners

`Logging/FrameworkChannels.ts` holds the reserved set. Adding a channel touches: `FrameworkChannels.test.ts` (a size assertion AND a "returns false for userland names" list that may use your new name as a negative example — invert/replace, don't delete), `FrameworkChannelCoverage.test.ts` (a sentinel list of channels that must be *actually emitted on* — add yours only alongside real emissions), and `docs/logging/index.md` (inline list, reserved table, and example snippets that may use your name as a userland example). `docs/logging/transports.md` has such a snippet too. Two scanner rules bind all new module code: every log call is literal `.channel("Name")` form, and bare `log().warn(...)` in framework source fails the suite. Reserving a name makes it a **userland boot error** — a breaking change to note.

### Required-config blast radius

A module that fail-loud-validates a `config/*.ts` file (the `REQUIRED_*_CONFIG_KEYS` pattern) makes that file required for **every full-boot fixture**: the feature-tier committed bases (`tests/Feature/fixtures/` — `minimal-app` is the composition base; composed override-only scenarios inherit from it automatically), the standalone committed trees, and the module-tier bootable fixtures (`src/modules/System/tests/fixtures/*`). Leave deliberately-broken negative fixtures broken (verify their assertion still fires *before* the new validation runs). The Config module's own fixtures are loader inputs, not bootable apps — they don't gain the file. Also: the fail-loud table in `docs/deployment/config-and-env-in-production.md` must gain a row (and lose any "not yet validated" carve-out) — the framework-general rules make table sync mandatory, not optional docs work. How the file reaches a fixture is a convention too: each required config has a `Testing/Internal/<Module>/<Module>FixtureDefaults.ts` that fixtures re-export, so a new one adds that file rather than copying the template's `env()` form into every fixture.

### RequestScope resolution and the two facade lifetimes

The ambient resolve shape is `container.resolve(token, frame.requestScopedInstanceStore)` — a positional store argument; memoisation happens inside the resolver only for REQUEST_SCOPED registrations. The two slot lifetimes, narrowing `channelContext` by its `channel` string, and the hybrid singleton are in the facades-and-helpers rule.

`channelContext` is written only by the kernels and typed as bare `object`; `TEST` and `OUT_OF_BAND` frames carry `{}`. A reader follows the Database module's `StatementAnnotator`: narrow on `frame.channel`, read the context structurally through a type-only import (`Context` / `CommandContext`), and treat `{}` as "no channel data", not a malformed frame. Per-invocation state that must work on every channel belongs on a request-scoped service resolved through the frame's store, not on the channel context.

Two facts bound teardown. `onRequestSettled` is the response broker's `onRelease`, which the server's buffered branch, its last-resort catch and a replacement body after a framework discard also trigger, so a listener must not assume its own stream caused the release: it receives the `ScopeOutcome` the stream ended the request with, and `completed` for a release the stream did not make (see *Scope outcomes: one recorder per invocation, disposal states it*). And a frame opened by hand with `RequestScope.run(...)` — `TEST` frames from `runInTestRequestScope` among them — never disposes its store, so disposal listeners never fire there. A feature that reports or tears down on disposal states its behaviour for hand-opened frames.

### The shutdown coordinator

Fixed step sequence: http-drain → app-callbacks → userland-module-hooks → framework-module-hooks → container-dispose → logger-close. Hooks run continue-on-error with a whole-run watchdog that names the in-flight step and module `displayName` (which must therefore survive minification). Framework hooks run in reverse array order (*The framework-module array and its order pins*). `shutdown()` may `log()` — the logger closes last.

### Time conventions

Durations and age arithmetic use the monotonic clock (`performance.now()`) — never `Clock`. Wall-clock timestamps use the static `Clock.now()` facade per call; `Clock` must never be constructor-injected-and-cached (its own docblock forbids it — `freeze`/`travel` would go stale). Long-lived timers copy the `ServerInstanceRecorder` shape: `setInterval(...).unref()` in a nullable field, idempotent teardown, a public static default cadence, an optional constructor option documented as a test seam only.

### Synchronous `register()` and cross-module settings

`FrameworkModule.register()` is synchronous and `ServiceContainer.resolve` is async, with no sync framework-singleton read — a module that needs another module's validated settings at register time re-reads the config tree (after its own validation, so its error contract is unchanged) and depends on array order in `FrameworkModules.ts`, which an order test must pin. *The framework-module array and its order pins* covers the shutdown pins, not register-order dependencies.

### Scope outcomes: one recorder per invocation, disposal states it

`RequestScopedInstanceStore.dispose(outcome)` takes a required `ScopeOutcome` (`Container/Types/ScopeOutcome`), and its disposal listeners receive it. Each kernel creates a `ScopeOutcomeRecorder` per request or command and disposes the store with what it saw; the first failure recorded wins. Writers today: the kernel catches, the pre-aborted dispatch, the HTTP kernel's route-handler wrapper (any throw leaving the handler, recorded before middleware can swallow it), the controller and command invokers' handler layer (a throw it renders never reaches the kernel), and a pending stream's settlement (`StreamedResponseBody.onRequestSettled`). Aborts are classified in one place, `Http/ExceptionHandling/RequestAbortClassifier` (client abort → `disconnected`, the shutdown sentinel → `shutdown`). Check: a new place that sees an invocation fail records through the invocation's recorder and classifies aborts through the classifier; a new disposal listener reads the outcome rather than guessing; a test that disposes a store states an outcome. Known gap (VOLT-579, post-MVP): a middleware's own throw that an outer middleware swallows around `next()` ends `completed`. Why it bites: a failure recorded nowhere makes an abandoned scope look completed, so request-end reporting (the unit of work's "staged but never committed" warning) fires on work dropped on purpose, and an abort classified twice reads as two different causes.

### A framework `typeName` reserves a class name against userland

A registration made with `registerFramework*(Ctor, …, "TypeName")` beats the userland dependency map in both the resolver and the structural validator, and nothing refuses the collision (`FrameworkInstanceRegistry`). That is why `GlobalUnitOfWorkEngineAccessor`'s docblock keeps the engine off the container. Check: register on the container only what userland injects; internal plumbing reaches its consumers through a returned handle, a constructor, or the module's own facade. Why it bites: an internal class registered as `ListenerRegistry` silently replaces a userland class of the same name wherever it is injected.

### Dev places classes by name, unexported ones included; a build places only exported ones

In dev the dependency map indexes every top-level named class, exported or not (`DependencyMapCompiler`, `ClassMetadata.exportKind` records `"none"`), and the validator places a constructor by its `.name`; a compiled build's class registry holds only exported classes and places by identity. Check: a new boot-time validation seam that takes class references (extra validation roots, a discovery list) refuses `exportKind === "none"` in dev too, with the same message a build gives. Why it bites: the class passes every dev boot and fails only in production.

### A headless kernel has no framework modules

`SystemKernel` defaults `frameworkModules` to `[]`, and `KernelBoot.test.ts` / `FrameworkModuleBootLifecycle.test.ts` boot kernels that way, some with compiled artefacts whose class registry is empty. Resolving an unregistered framework class there auto-wires it with no arguments (dev) or throws "Cannot resolve class … from the compiled class registry" (compiled). Check: kernel code that reaches a framework module's service guards with `container.has(Token)` and states its fallback, as the kernel's other framework-service reads do. Why it bites: an unguarded resolve crashes the headless boots, or quietly builds an empty instance that drops whatever the boot hands it.

### Framework modules see one instance across boots

`System/FrameworkModules.ts` constructs each framework module once, at import, and every `Application` boot in the process reuses those instances. Check: per-boot services are built inside `register()`, never in a constructor or a field initialiser, and `shutdown()` reaches the services it tears down through the container it is given, not a field another boot may have overwritten. Why it bites: two apps in one process (tests, embedded hosts) share the field, so one app's shutdown closes the other's service.

### Log files are shared between long-running processes

`Logging/Transports/RotatingFileTransport.ts` keeps its rotation state per process: when the file was opened, how many bytes it wrote, and an open write stream. The configs point every process at one `storage/logs/app.log`. `serve` used to be the only process long-lived enough to rotate; queue workers are not. Check: a new long-running process or a change to rotation states what happens when two processes reach a rotation, and what a process's open stream writes to after another has renamed the file. Why it bites: without coordination, a server's whole next day lands in a file named for the day before, and because `maxFiles` counts files, retention shrinks to a fraction of what is configured.

### Timer-armed durations stop at the timer ceiling

`setTimeout` past 2^31-1 ms fires at once with only a warning. `PromiseSettlement.MAX_WINDOW_MS`, `System/Config/ShutdownConfig` and `Database/Internal/TimerDelayCeiling` hold the bound where it matters today. Check: any setting or option that arms a timer validates to that ceiling as well as to `Number.isSafeInteger`, and a value that arms none (a delay stored as a date) is exempt. Why it bites: a generous `Duration.ofDays(30)` passes validation and fires immediately, so a job timeout ends every attempt at once.

### Shipped config files import heavy entry points as types only

A `config/*.ts` file is loaded before the modules it configures, and the shipped-config tests pin that it imports a module's entry point as a type only, in both shipped apps (`ShippedQueueConfig`, `ShippedMailConfig`). Check: a new config file writes its choices as string literals, or takes a value import only from a light entry point whose loading is already pinned (`Duration` from `voltis/datetime`). Why it bites: a value import of `voltis/http` or `voltis/queue` in a config file loads much of the framework while config is still loading.

### `SystemKernel.boot()` builds the whole HTTP stack on every channel

There is one boot path. It resolves the HTTP collaborators and constructs `ServerManager` for a served app, a one-shot command and a queue worker alike; only `run()` / `ServerManager.startAll()` is HTTP-only. Check: work that belongs to serving (walking a folder, reading a build artefact, a warning about routes) happens at server start, not at boot or in a framework `boot()`; anything that can fail there is weighed against failing a command or a worker. Why it bites: every `bun voltis <command>` and every worker pays the cost, prints the warning on a WARN console floor, and fails to boot on a file only the web server needs.

### `serve` exits with a failure code on a second signal

`Application`'s signal handlers treat a second `SIGTERM` or `SIGINT`, outside a short duplicate window, as a forced exit with code 1. A child with an inherited terminal also receives the terminal's `Ctrl+C` itself. `QueueSupervisor` waits on a child's own `exited`, not on pid polling, and the status file that carries the shutdown budget is removed during the drain. Check: a supervisor signals a child once, queues work that arrives during a stop, reads the budget before signalling, and does not relay a terminal signal the child already has. Why it bites: the forced exit reads as a failed boot.

### A build embeds the base path, and runtime files resolve against it

`voltis build` embeds the absolute application base path; the running bundle reads `config/*.ts` from it, and `docs/deployment/production-builds.md` says `dist/` is the only artefact to deploy. A framework module reads the base path from `container.applicationBasePath` in its `register()` and hands it to the service that needs it, as `ViewFrameworkModule` does. `Application` imports the module array, so a framework module that value-imports `Application` to get the path closes an import cycle. Check: anything else read from disk at runtime names its place relative to that path, updates the deploy sentence, and says how a framework module learns the path. Why it bites: the file is looked for at the build machine's path.

## Tests, fixtures and CI

### Maintaining existing tests without weakening them

Updating a pin, and never weakening one, is in the testing rules. Two traps they do not name.

A title or rationale comment that names the class an error CURRENTLY resolves to goes false the moment a subclass is introduced, while the assertions stay green — `toBeInstanceOf(BaseClass)` and a SQLSTATE check both hold for the subclass. The shipped example: `PgErrorTranslator.test.ts`'s "a statement timeout (57014) … stays a query failure" and the matching live case in `PostgresDriverSession.test.ts`, both true only until `StatementTimeoutError` exists. Whenever a plan adds a subclass, grep test titles and comments for the base class's name and retitle in the same change.

Moving a fixture can remove the bait it exists to plant. `Console/tests/Unit/CommandSourceDiscoverer.test.ts` writes `Application/Commands/…/*Command.ts` precisely so a broad `Commands` or `*Command.ts` scan fails; a folder rename keeps the old bait and adds the new file beside it, rather than moving the bait away — as the `Application/Actions/` rename did, its `*Action.ts` file written beside the old `Application/Commands/` bait.

### Framework-wide source scans auto-enrol new modules

`DebugSqlContainment`, `ControlByteContainment` (in `Testing/tests/Unit/`; `.ts`, `.json` and `.md` alike, test files included, and `tests/Feature/` too — only `fixtures/` directories are skipped), `PgImportContainment` and `FrameworkChannelCoverage` walk all of `src/modules`, not just Database — a new module, or a new test file, is scanned the moment it exists. Adversarial strings stay escapes, log calls stay literal `.channel("Name")` on a reserved channel, and pg / debug-render imports stay contained. Not every scan auto-enrols: see *Allow-list scans do not auto-enrol*.

### Test-support docblocks that name config blocks

`Testing/Internal/**` helpers (`LiveTestSupport.ts`, `QueryBuilderTestServices.ts`, `FakeDatabase.ts`, `DatabaseManagerTestWiring.ts`) document which config blocks they merge or override. Moving a block between namespaces stales those docblocks and no test catches it — grep the helpers for the block name in the same change.

### Helper defaults and "shipped default" titles

When a test helper's DEFAULT changes (test settings defaulting to `Plain` while the shipped config is `encrypted`), titles that say "the shipped default …" go false while the assertions stay green. Audit titles for "default" as well as base-class names; a case that proves the shipped value builds it from the fixture defaults, never from the test helper.

### Two platforms sharing one working tree and one database server

Some contributors run the suite on two platforms that share one checkout and one Postgres server, such as a macOS host and a Linux container over a bind mount or a file-sync share. Suites write into the tree (a committed fixture's `storage/`, the example-app's `dist/` and server lock files, coverage output), and the live harness owns `voltis_test` on whichever platform runs it. Per-machine git settings can differ too: a global excludes file on one side hides files the other side lists as untracked. Check: never run suites on both platforms at once; compare the two trees with identical git settings (`git -c core.excludesFile=/dev/null --no-optional-locks status --porcelain`, leaving out machine-local files), and run git on the shared side with `--no-optional-locks` so it never takes the shared index's lock. Why it bites: a concurrent run deletes the other platform's `storage/` or reaps its server lock, two live runs reset one database under each other, and a naive comparison of the trees never matches.

### Bun's test process model, and keeping the suite ready to run in parallel

By default `bun test` runs every file of one invocation in one process, sharing one global and one module registry, so module or static state persists from file to file; `--isolate` gives each file a fresh global, `--parallel=N` runs files in N worker processes (and implies `--isolate`), and `--rerun-each` repeats files in one process. The suites run sequentially today; running them in parallel is a goal. Check: a test or harness never depends on file order, on sharing a process with another file, or on module state carried between files; each live file keeps its data in its own schema and filters server-wide views (`pg_stat_activity`) to its own `application_name`; boots use composed fixtures in temp roots, never a committed fixture written in place; a test that genuinely cannot run beside others (server-wide state, signals, timing under load) says so in its docblock. Why it bites: a once-per-process flag silently becomes once-per-file under `--isolate`, a database-wide reset in one file destroys a parallel neighbour's tables, and every such assumption is one more thing to unpick before the suite can run in parallel.

### The override-header guard covers both tiers' overrides trees

`tests/Feature/Support/OverrideHeaderConvention.test.ts` enforces the `// Composed over …` header on every `.ts` file under `tests/Feature/fixtures/*/overrides/` and under each module's `src/modules/<Module>/tests/fixtures/*/overrides/` (today the Database `live-app`'s), with a non-vacuity pin per tier and a temp-tree case proving a module-tier file without the header is reported. Check: a fixtures tree in a new place (a sub-module's tests, a new tier) joins the scan, and a move of the guard keeps both roots. Why it bites: a tree the scan does not reach holds its headers by discipline alone, and a moved file without one breaks the convention silently.

### Allow-list scans do not auto-enrol

`Database/tests/Unit/ClassNameReadContainment.test.ts` (`SCANNED_DIRECTORIES`), `Events/tests/Unit/EventsModuleBoundary.test.ts` (`MODULES_ABOVE`) and `View/tests/Unit/ViewModuleBoundary.test.ts` (`BOUNDARY_SPECIFIER_PREFIXES`, `BOUNDARY_ENTRY_POINTS`) list their modules by name, unlike the walkers in *Framework-wide source scans auto-enrol new modules*. Check: a new module joins each list, and any reach assertion beside it, by hand. Why it bites: the module's `.name` reads, or an import crossing the boundary, go unguarded while the test stays green and reads as coverage.

### The PR template requires the session live tier for kernel finalise changes

`.github/pull_request_template.md` asks for `bun run test:session:live` when a PR touches `src/modules/Session/` or the HTTP kernel's finalise step, and CI does not run it. Check: a plan that edits `SessionLifecycle`, the binding contract, or a step of `finaliseResponse()` lists that tier among its gates. Why it bites: the only gate is the manual one, so a plan that calls the live tiers "untouched" waives it silently.

### `Errors/` folders are scanned against catalogues

`Http/tests/Unit/Errors/ResponseShapingErrors.test.ts` and `Console/tests/Unit/ConsoleErrorContracts.test.ts` walk their modules' `Errors/` folders and compare what they find with a table. Check: a new error class in a scanned folder gets its row in the same change. Why it bites: the scan fails on the new file without naming the test in the plan.

## The example app, the template and the build

### Build validation

`bun voltis build --minify` is the canonical check for anything touching DI, module discovery, facades, routing, or reflection-adjacent code — and `bun run test:e2e:build` supersedes it where the example-app is touched (it builds AND boots the minified app end-to-end). A plan that changes example-app config, modules, or boot output must keep that harness green. Neither command type-checks: `bun build` strips types, and the root `typecheck` covers only the framework package. Type-check the example-app from `apps/example-app` with `bun ../../packages/voltis-framework/node_modules/typescript/bin/tsc --noEmit -p tsconfig.server.json` (`-p tsconfig.json` names no files and checks nothing; the `.bin/tsc` shim needs `node`, which may be absent). Template files are type-checked by `System/tests/Unit/TemplateTypeCheck.test.ts`, which is slow-gated, so `test:all` skips it: a plan that touches the template runs it with `VOLTIS_TEST_SLOW=true`. It passes every template `.ts` file, keyed by its template-relative path, to `Testing/Internal/TypeScript/GeneratedStubTypeChecker`'s `check()` — it maps `voltis/*` to the framework source and reads the template's own aliases (`@shared/*`, `@modules/*`, …) from its tsconfig. The same holds for a generator stub that imports through an app alias (`create:repository`'s): the slow stub check passes the files it imports in beside it, the template's real shared base among them. Nothing temporary goes under `apps/example-app/modules/` — not even a throwaway type-check module: module discovery, the AST scanner, `schema:validate` and the e2e build all read that tree, so userland snippets (docs examples included) compile through `GeneratedStubTypeChecker` instead.

### Template ↔ example-app ↔ env sync

`packages/create-voltis/template/` is the canonical userland blueprint; the example-app mirrors it. A feature adding config or env surface touches, in lockstep: both `config/*.ts` files, both `env.schema.ts` files (module-specific vars `optional: true`), both `.env.example` blocks, and — for showcase-worthy features — an example-app demo per the example-app policy. Check for pre-wired stubs before creating files: export-map entries, empty `main.ts` barrels, and TODO-marked config stubs often already exist. The template is the structural blueprint, not a content lock: shared *bases* stay byte-identical across the two trees, while app wiring (`shared/Interface/Middleware/*`, `SharedModule.ts`) may differ, and so may a config file's values: the template's file is pinned to the framework's defaults by its module's `Shipped<Module>Config` test, and the example-app's file must name every setting the template's names (`System/tests/Unit/ShippedConfigSettings.test.ts`), with values of its own. A template folder survives only through a file — git keeps no empty folders, and the `create-voltis` scaffolder copies `.gitkeep` and `.md` files as text — so a placeholder folder carries a `.gitkeep` or a one-line `README.md`.

### Public entry points enumerated outside code

`.claude/rules/voltis-userland-app-structure.md`'s framework-API table lists every `voltis/*` subpath in the framework `package.json` `exports` map. Server (`ServerPublicApi.test.ts`), Pagination, Application and Domain (each `ExportSurface.test.ts`) pin their own `exports` entry with a drift guard; Database's `ExportSurface.test.ts` does not. A new entry point touches the rules table (the PR template's rules-sync line) and should ship a guard of that shape; nothing enumerates the full set, so a missing row is invisible to tests.

### The e2e build harness probes the example-app's demo table declarations

`apps/example-app/scripts/e2e-build-smoke-test.ts` boots the minified example-app and asserts the query-builder demo's compiled declarations, statement text and bind counts against `demoUsers` / `demoTeams`. Check: any edit to an example-app schema declaration or demo route runs `bun run test:e2e:build`, never just `bun voltis build --minify`. Why it bites: a declaration change can pass every unit tier and still change the compiled text the harness pins.

### The e2e build smoke is frozen and database-free until VOLT-939

`apps/example-app/scripts/e2e-build-smoke-test.ts` boots the minified example-app with no database, and is frozen until its post-MVP refactor (VOLT-939; the internal testing rules state the freeze): it is kept passing, but gains no step and is not restructured. Check: a plan verifies new behaviour under minification in the owning module's live tier, building its fixture with `LiveApp.buildMinified()` and running the bundle with `entry: LiveApp.BUNDLE_ENTRY`, never by extending the smoke; a database-backed demo is checked by hand against `voltis_dev`. Why it bites: a plan step that adds to the smoke breaks the freeze, and one that needs a database there cannot pass. A page that saves a session needs the database too.

### The e2e smoke pins demo output, and a throwing stub is safe only until a demo reaches it

Beyond *The e2e build smoke is frozen and database-free until VOLT-939*, `apps/example-app/scripts/e2e-build-smoke-test.ts` asserts `calendar:sync --dry-run`'s exit code and stdout and the exact listener order of `ActivityPingedEvent`. Example stubs such as `GoogleCalendarAdapter` throw `Not yet implemented`, which nothing reaches today. Check: wiring a demo through a stub gives the stub a body, keeps a dry run off that path, and adds a demo's listeners to a new event rather than a pinned one. Why it bites: under the sync driver a job runs inside the command, so its stub's throw becomes the command's exit code, and a new listener on a pinned event changes the compared order.

## Documentation

### Docs that state contracts

Some docs are load-bearing: the deploy-contract fail-loud table, the reserved-channel list, doc lines that say "not yet built/validated". A change that falsifies such a line must fix it **in the same change** (doc-truth maintenance) even when the feature's own docs pass is deferred — a false contract claim is a bug, deferred docs are a policy. Distinguish the two explicitly in the plan. Helper docblocks and doc rows that state an absence ("nothing filters a retired row out of a query" on `softDeletes()`, "nothing updates `updatedAt`" on `timestamps()`) go false the day a feature starts doing it — grep for the helper's name when adding behaviour behind it.

### Where contracts are bound is stated in many places

A module's contracts are bound in its service provider (the example-app's `CalendarServiceProvider`), and that convention is restated by the generator's printed next steps (`Console/Generators/RepositoryCreateCommand`), the userland-structure rule, the example-app README, and several docs pages: `core-concepts/modules.md` (its *Full Module Example* among them), `service-providers.md`, `controllers.md`, and `architecture/dependency-injection.md`'s remarks on string tokens. Check: a change to where or how contracts are bound sweeps every one of them, snippets included, in the same change. Why it bites: when the example-app moved its binding into the provider, four docs snippets and the README went on binding in the module class, and nothing failed.

### The docs' enumeration seams

A new docs page or cluster is reachable only through the indexes that enumerate its siblings: the cluster's own `index.md` (the only place its pages are listed), `docs/README.md` (one bullet per cluster; the HTTP pages as sub-bullets), `docs/database/index.md`'s *At a glance*, *Module documentation* and *Architecture in one paragraph*, the root README's per-directory lines, and the Database `CLAUDE.md`'s docs-upkeep paragraph. Index pages carry no `## Related` footer, and entries marked *(coming soon)* link pages that do not exist yet. Check: each new page lands in every index that lists its siblings, a cluster index lists only its own pages, and a link check exempts *(coming soon)* entries. Why it bites: a page reachable from one index but missing from another is undiscoverable by the documentation rules, and a second enumeration breaks their one-owner rule.

### Vocabulary copied outside its declaration

`ScopeFailureReason` is repeated in `RequestScopedInstanceStore.types.test.ts`, `ScopeOutcomeRecorder.test.ts` and `docs/architecture/request-lifecycle.md`. `Database/tests/Unit/Orm/UnitOfWork/ScopeEndReporter.test.ts` holds a record keyed by every reason, which stops compiling until it gains a new one, and `RequestAbortClassifier.abortFailureReason()` answers one of two reasons, so a third kind of abort reads as a disconnect until it is taught. The statement annotator's origin keys (`route`, `command`) are repeated in `docs/database/monitoring.md`, `docs/database/index.md`, the Database `CLAUDE.md` and the `config/database.ts` comment of each shipped app, which no test compares. Check: a new reason, channel or key updates each copy, both config files' comments among them. Why it bites: types and tests stay green while a quoted union and a shipped comment go false.

### "HTTP request or console command" is built into messages and quoted

`UnitOfWorkUnavailableError` builds that phrase into both of its messages, and `database/errors.md`, `database/orm/unit-of-work.md`, `core-concepts/application-layer.md`, `database/orm/table-repositories.md`, `database/configuration.md` and `database/transactions.md` quote or echo it. Check: a new channel decides the wording once and sweeps every quote with it. Why it bites: a job's stray promise is told it outlived an HTTP request or a console command, and the docs repeat the claim.

## Http

### Error-body content negotiation

`DefaultExceptionHandler` renders `{ code, message, errors? }` as JSON only when `HttpRequest.wantsJson()` — an `Accept` ranking JSON, or the XHR header; a bare `fetch()` sends `*/*` and receives the HTML error page, and the JSON `message` is status-prefixed. Any test, harness or verification step asserting a framework-rendered error body sends `Accept: application/json`; route-rendered JSON is unaffected.

### Request-bound helpers on serialisable value objects

A class instance that carries a request-bound helper (a link builder holding the `HttpRequest`) must hold it non-enumerably — an ES `#field` — because `response.xml()`'s builder, inspectors and `toEqual` walk own enumerable properties and ignore `toJSON()`; a TS `private` field is an ordinary enumerable property at runtime and would serialise the whole request.

### The two action invokers

`ControllerActionInvoker` is built once per `HttpKernel` and `ConsoleCommandInvoker` once per `ConsoleKernel`; per-request data reaches them only through the kernel's per-request closure or `ConsoleCommandInvocationOptions`, and their test harnesses construct and call them directly (`ControllerActionInvoker.test.ts`, `ConsoleCommandInvoker.test.ts`, `ConsoleCommandDependencyInjection.test.ts`). A controller's or command's own exception handler renders a throw before the kernel's catch sees it. Check: per-request state threaded into an invoker changes its call signature or options type, and every harness call with it; anything that must learn a request failed is told by both the kernel catch and the invokers' handler layer (the scope outcome recorder is the shipped example, *Scope outcomes: one recorder per invocation, disposal states it*). Why it bites: a new `invoke()` parameter breaks dozens of literal harness calls, and a failure a controller-level handler rendered looks like success to the kernel.

### Http error placement

Http keeps mechanism errors in sub-feature `Errors/` folders (`Cookies/`, `Headers/`, `Streaming/`, `TrustedProxy/`, `Routing/`…). Multi-error families share an abstract base extending `Error` with `abstract readonly code` (`CookieError`, `HttpHeaderError`, `HttpStreamingError`); single-error folders extend `Error` directly (`NonCloneableTransformResultError`, `GroupSecurityHeadersOptOutError`) with an `http-`-prefixed kebab code. Check: a new Http error names its folder, base and code in the plan, and extends `Error`, never `HttpException`. Why it bites: `DefaultExceptionHandler` renders an `HttpException`'s own message to the client and skips logging below 500, so a programmer error built on one either blames the client and never reaches the logs, or leaks its internal detail into the response; a plain `Error` is logged in full and answered with a generic 500.

### The HTTP default handler gives other modules' errors their statuses

`Http/ExceptionHandling/DefaultExceptionHandler` translates channel-agnostic errors at the HTTP boundary: Validation's `ValidationException` (422), DateTime's `InvalidHttpDateError` (400), and the database module's `RecordNotFoundError` (404, `EntityNotFoundError` with it) and `StaleEntityError` (409), each suppressed from the error log like any 4xx, the database pair with generic bodies since their messages carry statement text and table names. The statuses are stated in `docs/core-concepts/exception-handling.md`, `docs/core-concepts/http/headers.md`, `docs/database/errors.md` and `docs/database/query-builder/reading.md`. Check: a new mapping lands in both `report()` and `render()`, with its body chosen so no server detail reaches a client, the docs that list the mappings, and a test pinning the branch by its code, not its status alone; a userland mapping still runs first. Why it bites: a branch added to `render()` alone answers 4xx but floods the error log, and one that renders the error's own message can leak the SQL text.

### The cookie jar's defaults, and its plaintext downgrade

`CookieManager` fills any attribute a cookie leaves unset from `http.cookies.defaults`, `domain`, `sameSite` and `secure` among them, and resolves `secure: "auto"` from the environment name, never from the request's scheme. An explicit `.encrypted()` is written plain, with only a warning, when the name is in `http.cookies.except`, `encrypt` is false, or no crypto is configured. Attribute and prefix rules are judged at flush, so a bad combination is a 500 on the first response that sets the cookie. Check: a framework cookie that carries a credential sets every attribute itself, validates its name and attributes at boot against the manager's rules, and refuses a configuration that would write it plain. Why it bites: a jar-wide `domain` sends a session cookie to every subdomain, and the mistake shows only in production.

### `finaliseResponse()` can run more than once, and a flush failure empties the cookie jar

The success path's `finaliseResponse()` call sits inside the kernel's `try`, so a throw after one of its steps reaches the `catch`, which resets the response and finalises again. A cookie-flush failure resets the response inside the flush step, which empties the jar, then renders the server error without running the earlier steps again, without re-applying the CORS headers and without recording a failure on the scope's outcome recorder. Three responses never reach `finaliseResponse()` at all: the draining 503 and the last-resort 500 that `HttpServer` builds, and Bun's own 413. Check: a step added to finalise is safe to run twice, records its outcome before anything after it can throw, and says what a flush failure does to what it queued. Why it bites: a write stands in the database while the cookie that should carry it was dropped with the jar.

### Cache headers: the guard is their last writer

`Http/Headers/CacheHeaderGuard` runs as the HTTP kernel finalises a response, after the cookies are flushed, and nothing writes cache headers after it. A response with no `Cache-Control` leaves with `private, no-cache`; one that sets a cookie, or was marked with `response.forbidSharedCaching()` (reading the session marks it), is narrowed to a private `Cache-Control` and loses every header a CDN reads in its place (`CDN-Cache-Control` and its vendor forms, `Surrogate-Control`, `Edge-Control`, `X-Accel-Expires`). A response that never reaches `finaliseResponse()` (*`finaliseResponse()` can run more than once, and a flush failure empties the cookie jar*) never reaches the guard. Check: a feature whose response is for one visitor marks it with `forbidSharedCaching()` rather than writing headers, and nothing new writes a cache header after the guard. Why it bites: the guard knows a response is for one visitor only from a cookie, the session or that mark; per-visitor data reached any other way is cached as its headers say.

### A group registers through `Router.registerRouteDefinition`

Anything a route group registers is pushed into the router's route definitions, which feed the compiler, the named-route registry, the controller-action index, `count()` and the body-size scan; middleware keys such as `HttpGroup.Web` are expanded and frozen only for those definitions, and a matched handle needs a compiled record. Check: a new kind of registration that must carry a group's middleware but is not an ordinary route says where it is stored, how its middleware is expanded and frozen, and which indexes it stays out of. Why it bites: stored with the routes it is matchable and reachable by URL generation; stored apart it has no expanded middleware.

## Console

### The serve status box

`Console/Commands/ServeCommand.renderStartupBox()` is a hard-coded `BoxLine[]` — there is no status-line registry or hook. A module contributing boot lines extends it directly (the framework's existing style; only two `io.box` call sites exist). Every interpolated value originating outside the process — server version strings, error text, config values — passes through `io.sanitise(...)` at the render site. Check whether any test pins box content before assuming additive safety.

### Bootless commands that import userland source

`schema:validate` is the one bootless command that imports userland source (`Console/SchemaValidation/SchemaSourceLoader`); the manifest reads command files through the AST without executing them, so no other bootless command can be broken by a userland file that needs a booted app. A bootless `import()` runs with no config tree, no `.env` and no bound facades, so an imported file that calls `config()`, `db()` or a facade at module scope throws — the loader classifies those through `BootlessAccessErrorSignatures` as the `import-needs-application` finding, distinct from a broken declaration. Check: a new bootless command that imports userland files reuses that classification rather than reporting the raw error. Why it bites: the raw error blames the file's declarations for a bootless-tier limitation.

### Console reaches into Database through pure classes, never `Internal/`

`Console/Commands/ServeCommand.ts` imports the module-root `DatabaseManager`; the schema tooling (`Console/SchemaValidation/`, `SchemaValidateCommand`, `TableCreateCommand`) imports pure `Database/Schema/` classes and types — `SchemaRegistry`, `SchemaValidator`, `TableReference`, `TableDefinition`, `EnumColumnDefinition`, the finding types — and `SchemaDefinitionError`. Nothing in Console imports any module's `Internal/`, and `Database/Internal/` holds connection, config and routing wiring with no filesystem I/O. Check: a console feature that needs discovery or loading keeps that code in a Console support folder (`Console/Manifest/`, `Console/SchemaValidation/`) and imports only pure Database classes. Why it bites: the module-pattern rule discourages deep imports into another module's internals, and `Database/Schema/` is contractually pure, so I/O has nowhere honest to land inside Database.

### Module boundary scans are comment-blind text scans

`Console/tests/Unit/ConsoleModuleBoundary.test.ts` fails on the text `@voltis/modules/Http` anywhere in Console source, and `Pagination/tests/Unit/PaginationModuleBoundary.test.ts` fails on `@voltis/modules/Pagination/` anywhere in Http source — value imports, `import type` lines and docblocks alike. Check: a type an Http or Console file needs from the banned module is reached structurally or through a module both may import (Container), and comments name the concept, not the path. Why it bites: a type-only import or a path in a docblock trips the scan, and the fix is a placement decision, not an edit.

### A table declaration's names are derived in one place, for its writer and its importers

`create:table` writes a declaration and `create:repository --table` / `create:resource --table` import one, so all three must agree on its file name, export, directory and import path. `Console/Generators/TableDeclarationNaming` owns those facts (the `Table` suffix, `Infrastructure/Persistence/Schema/`, the acronym rule, the refused exports), and `Console/Generators/NamedTableDeclaration` is the one reader of a `--table` value: its refusals, the tree it imports from (the target module's `Schema/`, else the shared tree's when only that declares the table), and the printed `create:table` command, named so it reproduces the imported file. A generator that takes `--table`, or a change to where declarations live, goes through these two classes — a second derivation forks the file the importer names from the file `create:table` writes, which only the agreement tests and the slow stub compile catch.

### The framework command table is closed

`Console/tests/Unit/FrameworkCommandRegistry.test.ts` names every framework command and its tier, titles the application tier by name, and calls every `create()` with a null container and application. `docs/console/serve-and-production.md` lists the tiers in prose. Check: a new framework command joins the table, the title and the page, and its factory takes no arguments, reading `this.context.application` as `ServeCommand` does. A userland command with the same name then collides with `DuplicateCommandNameError`, which is a breaking change to note. Why it bites: the exact-name test fails on every addition, and a factory that needs the application fails the null-context call.

## Validation

### `ValidationContext` is rebuilt as literals

`Validation/Contracts/ValidationContext` is exported, created once per run in `SchemaValidator.runWithMessages` (which every validation entry point passes through), and rebuilt as fresh object literals for nested schemas (`SchemaValidator`) and array items (`Fields/ArrayField`); test helpers (`ComparisonRules.test.ts`, `ValidationHelpers.test.ts`) build literals too. Check: a new member is required rather than optional, created in `runWithMessages`, and carried by spreading the parent context at both rebuild sites and in the helpers. Why it bites: an optional member missed at one rebuild site is silently dropped for exactly the nested and array values that exercise it.

### Validation schemas are built once, before the request is in reach

A `RequestValidation` builds its `schema()` once per instance with no access to the request — `HttpRequest.validate` constructs the class bare — and for form bodies and console argv it is built before `prepare()` runs (JSON bodies build after). Check: a feature whose rules need per-request values (a route id, the current user, a tenant) states that those values are captured when the chain is built, so the schema is written inline where they are in scope, and never takes them from the payload. Why it bites: a value stashed in `prepare()` works for JSON posts and arrives `undefined` for form posts and argv, silently changing what the rule checks.

## Domain and Application

### `DomainPurityBoundary`'s non-vacuity check names a file through `DomainEvent`

`Domain/tests/Unit/DomainPurityBoundary.test.ts` lists the specifiers Domain may import AND asserts, to prove its scan sees outside imports, that the list includes `@voltis/modules/DateTime/Clock` — imported only by `DomainEvent.ts`. Check: a change to what `DomainEvent` imports retargets that assertion in the same change, and admitting a new specifier pins what that file itself imports. Why it bites: moving `DomainEvent`'s clock read elsewhere turns the non-vacuity check red although Domain stayed pure.

### The lists of the bases that carry the commit methods

The application bases with the unit-of-work methods are enumerated in several places that must move together: `UnitOfWorkGatewayBoundary.test.ts` (`BASE_PATHS`), `Application/tests/Integration/CommitMethods.test.ts` (`BASES`), `ApplicationBases.types.test.ts`'s title, `UnitOfWorkGateway`'s docblock, the Database `CLAUDE.md`'s gateway bullet, the architecture and userland-structure rules, and the docs (`application-layer.md`, `controllers.md`, `middleware.md`, `database/orm/index.md`). Check: a new base class, or a method added to every base, updates each list in the same change. Why it bites: the lists are green when stale, so a base outside them goes unguarded and the docs say "every base" of a set that grew.

## Database

Read with `src/modules/Database/CLAUDE.md`, which states the module's invariants; these are traps it does not state.

### Database's redaction scan reads comments too

`Database/tests/Unit/TargetRedactionContainment.test.ts` greps raw file text, comments included: for `ResolvedConnectionTarget` and `postgres://${` across all non-test framework source, `Testing/Internal` included (only `FakeDriver` and `LiveDatabaseHarness` there may hold a target), and for `.password` across Database and `Testing/Internal/Database` (only `FakeDriver` there may read it). The module's other surface pins (`ExportSurface`, `DBFacade`, the errors catalogue, the shipped parity tests) are in the Database `CLAUDE.md`. Check: a new helper or docblock avoids those substrings. Why it bites: the scan fails on a comment, without the plan naming the test.

### Overloaded builder terminals and the `*.types.test.ts` derivations

`ReturnType<…["paginate"]>` over an overloaded method resolves the LAST call signature, so a shape pin derived that way silently re-targets the moment a terminal gains a second overload. Derive every overloaded terminal's shape from a call expression per overload — a never-called function that calls it — and pin `Awaited<ReturnType<typeof thatFunction>>`. Check `Database/tests/Unit/Query/Types/*.types.test.ts` whenever a terminal grows an overload.

### Error `code` literals and subclassing

A family subclass that pins `code` with `as const` cannot be subclassed with a new code — the subclass's literal is not assignable to the base's. Widen the base to a `Types/<Family>Code.ts` union (the `QueryExecutionError` / `DatabaseQueryFailureCode` shape), narrow in each subclass, export the union type-only from the barrel, update the errors page's code cell, and keep the catalogue's code-uniqueness pin green.

### Helper files are named for their export, and the completeness pin carries floors

`Database/tests/Unit/HelperExportCompleteness.test.ts` requires every file under `Database/Schema/Helpers` and `Database/Query/Helpers` to be exported from `main.ts` as `export { <fileName> } from ".../<fileName>"`, both directions, exactly once — so a helper named `index()` must live in `index.ts`, and `MINIMUM_HELPER_COUNTS` is a floor that stops being one unless it is raised as helpers land. Check: the file name equals the export, the barrel line is verbatim, the floor is raised. Why it bites: the pin is a scan, so a new helper trips it without naming any test, and a stale floor passes silently. The scan covers only `Schema/Helpers` and `Query/Helpers` (`HELPER_DIRECTORIES`), so a new `Helpers/` folder elsewhere in Database is unguarded until the list is widened.

### The column phantom state and the modifiers that construct rather than clone

`ColumnState` has literal constructors in `Database/Schema/Types/Fresh.ts`, `Database/Schema/Types/Override.ts`, `StateOfCell` in `Database/Query/Builders/Types/NamedQueryColumns.ts`, and the spelled-out return types of `idPrimaryKey()` and `uuidPrimaryKey()`; its shape consumers are `InsertOf`, `UpdateOf`, the insert and update shapes in `WriteValues`, the required-keys derivation, and `WritableKeys` — the one reader of `generated`, which every write shape and `WriteScope` go through. A new phantom field lands in all of them or the shapes drift silently. Runtime facts travel through `ColumnDefinitionPatch`, `currentPatch()` and every `cloneWith()`, but `array()`, `oneOf()`, `encrypted()`, `collate()` and `configuration()` construct fresh definitions and carry only what they are told. A new family class must also be registered in `WithState`'s `FamilyDeclaration`, or the shared modifiers type it as the base class. Check: every literal constructor, every consumer, every constructing modifier, and the family registration. Why it bites: a dropped fact or a missing field fails no test and no type check.

### Database already reaches Validation at runtime, through Pagination

`Database/DatabaseManager` and `Query/Builders/SelectQueryBuilder` import `Pagination/Request/PaginationRequestReader`, which imports Validation's `v`, `ValidationException` and message helpers — so the `voltis/database` barrel, `DatabaseManager`, `DatabaseConnection` and `QueryBuilderFactory` all lead back into `Validation/Fields`. Check: any Validation code that needs the Database module imports only files with no path back (`Database/Helpers/db`, the error classes, `Schema/TableReference`, the expression classes, `Query/Helpers/and`), takes the manager, connection and builders `import type`, keeps every such import in one seam class, and pins it with a boundary scan in the style of `Validation/tests/Unit/DateTimeFieldParserBoundary.test.ts`. Why it bites: the cycle loads today only because `v` builds its fields lazily; one top-level use inside the loop fails depending on which module loads first. `Validation/tests/Unit/DatabaseRowProbeBoundary.test.ts` walks the transitive runtime imports of the probe's Database files — through `Testing/Internal/Boundaries/RuntimeImportGraph`, the one import walker every boundary scan shares — and `Expression` reaches the grammar through `QueryGrammarResolver` — so build-time logic added to the grammar is walked from Validation; keep it in the builders.

### A caught server error does not rescue the caller's transaction

Any failed statement aborts the Postgres session: `Transactions/TransactionSession` marks it aborted, every later statement throws `TransactionAbortedError`, and a callback that returns normally is rolled back by `TransactionSettler` and rejects. Check: code that queries on a caller's behalf — a validation rule, a helper, an existence probe — never catches a server error to turn it into an ordinary outcome; it validates the value in JavaScript against the column's domain first (read from the column definition's recorded `sqlType` / `declaredDecode`) and lets server errors propagate. Why it bites: the catch looks like containment and passes every test outside a transaction, while inside one the caller's transaction is already doomed and the next statement becomes a 500.

### Statement assembly on the query builders

The select, update, delete, merge and insert builders each keep the node they were given privately (`rawNode`) and expose `node`, the statement as it runs: the raw node passed through `Query/Builders/Internal/SoftDeleteAssembler` (the soft-delete read filter) and, for the writes, `ManagedColumnAssembler` (see the Database `CLAUDE.md`), built once and memoised per builder instance (the insert builder takes its select already assembled, through `toSelectNode()`, and hands its upsert arm builder the unassembled `writtenStatement`) because CTEs match their references by object identity (`PostgresQueryGrammar.declaredCteFor`, `recursive()`'s self-reference). Every outward read goes through `node` — `compile`, `statementNode`, `toSelectNode`, `toNamedQuery`, `single`, the template splice, every terminal, `count`, `exists`, `stream`, `keysetContext`, `projectedAs`, `first()`, `combine`, and the write node a write builder hands to `ReturningQuery.over` (so `returning()` and `as()`); derivation (`where`, `join`, `limit`…) and the unrestricted-write guards read `rawNode`. The grammar refuses an `ON` on a cross join. Check: a new clause method derives from `rawNode`; a new outward read uses `node`; anything else injected at build time joins the assembler, never the grammar (*Database already reaches Validation at runtime, through Pagination*). Why it bites: an outward read of the raw node silently skips the filter — `execute()` filters while that path does not.

### Database reaches Http and Console at runtime

`Database/Query/Builders/SelectQueryBuilder` imports `Pagination/Exceptions/InvalidCursorException`, which imports Http's `HttpException`; Pagination's link builder imports `Http/Url`; and `Query/Builders/StatementBuilder` imports `Console/Io/ControlCharacterSanitiser`. Console also reaches Database at runtime already (`ServeCommand` imports `DatabaseManager`; `schema:validate` and `create:table` import schema classes), but Http's only runtime edges into Database, and the application bases' in Console and Application, go through `Database/Orm/UnitOfWork/UnitOfWorkGateway`, whose closure is a slot accessor, the request scope and two errors — beside `Http/ExceptionHandling/DefaultExceptionHandler`'s imports of `RecordNotFoundError` and `StaleEntityError` (*The HTTP default handler gives other modules' errors their statuses*), whose closure is `DatabaseError`, `PersistedSubject` and `readConstructorName`. Check: a base class calling into the ORM adds a method to the gateway rather than importing anything heavier; the engine, builders and option types stay `import type`; `Database/tests/Unit/UnitOfWorkGatewayBoundary.test.ts` pins the gateway's closure with the shared `RuntimeImportGraph` (*Database already reaches Validation at runtime, through Pagination*). Why it bites: a value import of anything heavier closes a module-level cycle that loads or fails depending on import order.

### The unit-of-work slot, its gateway and the per-scope state

The engine (`Database/Orm/UnitOfWork/UnitOfWorkEngine`) is one process-wide instance on `Database/Internal/GlobalUnitOfWorkEngineAccessor`, bound in `DatabaseFrameworkModule.register()` right after the manager's slot, never container-registered, and reset in `FrameworkGlobalsReset`. It is built with the container, which its commit executor uses only to resolve the request's `DatabaseRequestState` for the open-manual-transaction refusal, and with settings read from `database.orm` and `database.transactions`, whose `afterCommitHookFailure` its callbacks follow. It keeps no request's state, but it does hold the persistence registry, which is weakly keyed by object across every request. Each request scope's state lives in that scope's instance store under `voltis.framework.UnitOfWork.state`, created with no await between lookup and registration, and its disposal listener closes over the state (the store clears before listeners run). The application bases reach the engine only through `Database/Orm/UnitOfWork/UnitOfWorkGateway`, whose runtime imports stop at the slot accessor, `RequestScope` and `UnitOfWorkUnavailableError`; everything else it names is `import type`. Check: Http, Console and Application import the gateway, never the accessor or the engine (pinned by `UnitOfWorkGatewayBoundary`); the "outside any scope" test is `RequestScope.currentFrame() === null`, never `hasActiveFrame()`; nothing awaits between reading and creating a scope's state. Why it bites: a heavier gateway import closes the Http → Database → Pagination → Http runtime cycle; `hasActiveFrame()` would turn a late `commit()` from an ended request into a silent no-op instead of `scope-ended`; an await inside state creation could give one request two units of work.

### Database reaches Domain internals through one bridge

`Database/Orm/Internal/DomainBridge` is the only Database file that imports `Domain/Internal/` (`StructuralEquality` for value comparison, `EntityIdentityProtocol` for reading an entity's identity and for assigning and clearing database-generated ids); Domain imports nothing from Database. Check: new ORM code compares values and assigns identities through the bridge, and Domain types (`EntityKey`, `EntityIdentityCarrier`) are imported from `Domain/Types/`, never from `Domain/Internal/`. Why it bites: a second importer spreads Domain's internal protocol across the module, and a Domain → Database import would close a cycle between two modules meant to stay one-directional.

### Snapshots copy what the equality judge compares by content

`Database/Orm/UnitOfWork/WriteShapeSnapshot` takes every snapshot the unit of work later compares an object against, copying arrays, plain objects and `Uint8Array`s so nothing in a snapshot changes with the object; `Domain/Internal/StructuralEquality` (reached through `DomainBridge`, *Database reaches Domain internals through one bridge*) compares exactly those kinds by content, and everything else by `equals()` or identity. Check: a new place that records or refreshes a snapshot (the commit's apply, tier-2 hydration) goes through `WriteShapeSnapshot.capture`; a kind `StructuralEquality` starts comparing by content is copied by the snapshot too, and a kind the snapshot copies is compared by content. Why it bites: a cell shared with the object compares equal to itself after an in-place edit, so the change is silently never written; a cell copied but compared by identity never compares equal, so every commit rewrites it.

### A commit's write order reads the schema's foreign keys

`Database/Orm/UnitOfWork/WriteOrder` orders a commit's writes from the foreign keys of the tables it writes: `TableDefinition.foreignKeys`, each key's `target()` thunk (called at the first commit that writes the table, then cached per definition), `ColumnOwnership.ownerOf` on the first target column to find the referenced definition, and `deferrable` (`initially deferred` keys order nothing). Tables are compared by `TableDefinition` identity, so an `alias()` reference's columns resolve to their table. Check: a change to how a foreign key records its target, or to which references `ColumnOwnership` registers, keeps `WriteOrder` able to find the referenced table; a new deferrability state is classified there; `CommitPlanner` stays the only caller. Aggregate parts depend on this order (*Aggregate parts lean on the via foreign key the write order reads*). Why it bites: a target the order cannot resolve orders nothing, so a parent row can be written after its child and the INSERT fails on the foreign key at the database instead of being ordered correctly.

### Aggregate parts lean on the via foreign key the write order reads

`Database/Orm/Parts/PartBindings` checks, when an aggregate repository is first used, that each part's via column has a foreign key to its owner's one-column key that is not `initially deferred`, calling the key's `target()` thunk itself, because the commit relies on `WriteOrder` (*A commit's write order reads the schema's foreign keys*) placing the owner's INSERT before its parts' and their DELETEs before the owner's. A part of a new owner whose key the database generates has its INSERT built only when its turn comes, from the keys that attempt's earlier INSERTs returned (the `insertedKeys` map in `CommitExecutor.runStatements`); a removed owner's part rows are deleted by via, nested levels through subqueries that read retired owner rows too (`withTrashed()`). Check: a change to which foreign keys `WriteOrder` follows (deferrability, alias resolution) is mirrored in `PartBindings`' refusals; nothing hands a lazily built INSERT the keys of an earlier attempt; a part DELETE's owner subquery never takes the live filter. Why it bites: an owner ordered after its part leaves the via cell without a key, which the NOT NULL via column refuses, or makes the owner's DELETE fail on its parts' foreign key; keys kept from a rolled-back attempt point parts at rows that are gone; a filtered owner subquery leaves a retired owner's parts behind, and the DELETE above them fails.

### The ORM suites' fake reads the grammar's statement text

`Testing/Internal/Database/FakeOrmDatabase`, the ORM layer over the shared `FakeDatabase` (its answering layer, which a test's own scripts beat), answers repository statements by reading their text as the Postgres grammar writes it: a select by its leading `select "<table>".` and its `"<table>"."<column>" as "<alias>"` projection, the first `"<table>"."<column>" = $n` or `= any($n)` comparison after `where`, and an INSERT by its `insert into "<table>" (<columns>)` list and its RETURNING aliases. Check: a grammar change to how a builder writes a projection, a key comparison, an IN list or an INSERT … RETURNING is run against the ORM suites (`AggregateRepositoryCommits`, `AggregateRepositoryRefusals`, `TableRepositoryRelationLoading`, `RelationDeclarationRefusals`) and the fake's own test, and the fake follows the new text. Why it bites: a fake that stops recognising a statement answers it with no rows, or with every row its table holds, so the ORM suites fail, or pass, for reasons that are not the ORM's.

### Relations find their keys in the schema and share the row binding's identity slot

`Database/Orm/Relations/ForeignKeyResolver` works out each relation's keys from `TableDefinition.foreignKeys` the first time a read asks for it (kept on its `RelationNode`), calling each key's `target()` thunk and resolving the referenced table with `ColumnOwnership.ownerOf`, compared by `TableDefinition` identity as `WriteOrder` does (*A commit's write order reads the schema's foreign keys*). The rows a relation loads are tracked under `Repositories/Internal/RowPersistence.bindingFor`, whose mapping (`row`) and table definition name the same identity-map slot as any `TableRepository` over that table, so a row loaded by a relation and the same row read through its repository are one object; a loaded relation is an own enumerable property of the row, which `RowWriteShape` leaves out of the write shape. Check: a change to the identity map's key (mapping, table definition), to `RowWriteShape`'s column-only read, or to which references `ColumnOwnership` records is run against `TableRepositoryRelationLoading` and `RelationDeclarationRefusals`. Why it bites: a relation-loaded row that misses the repository's slot becomes a second object for one row, and an edit to one copy is lost or committed over the other; a relation property counted in the write shape makes every loaded row look changed, so commits rewrite it and the request-end report flags it.

### Relation filters lean on the builder's subquery scoping

`Database/Orm/Relations/RelationFilter` builds `whereHas()`, `whereDoesntHave()` and a handle's `exists()` / `count()` as nested correlated subqueries through the ordinary select builder, and relies on four of its behaviours: the soft-delete read filter is applied inside every subquery to each soft-delete source, an `alias()` reference included; `withTrashed()` with no argument lifts it for that one builder's sources only, never a nested subquery's; a column reference resolves to the nearest enclosing source of its alias, so a level whose table's name would hide an outer table is read under a generated `voltis_relation_<n>` alias, with its narrowing checked by primary key in a subquery that reads the table under its own name; and `freeAliases` reports only the filtered table's alias once every level is nested. Check: a change to how the builder scopes the soft-delete filter, `withTrashed()`, alias resolution or free aliases is run against `TableRepositoryRelationFilters` and the relation-filter live smoke. Why it bites: a `withTrashed()` one level asks for that reached a nested subquery would let retired rows into the levels inside it, which did not ask for them, and a filter that hides an outer alias correlates to the wrong row — both run and return plausible rows, with nothing failing.

### A belongsTo() load tells a retired row from a missing one by reading it

`Database/Orm/Relations/RelationLoader` reads a `belongsTo()`'s related rows with `withTrashed()`, in the one statement that reads the live ones, and sets the retired ones aside by their soft-delete cell (`TableDefinition.softDeleteColumn`, a property name), untracked: a key whose row is retired loads `null`, and a key no row holds is `RelationIntegrityError`, judged against one snapshot. It relies on the related select reading every declared column under its property name, the soft-delete column included, and on that cell being null exactly when the builder's read filter keeps the row. Check: a change to the columns the loader's related-row select reads, to how the read filter decides a row is live, or to how `softDeleteColumn` is named is run against `TableRepositoryRelationLoading` and the relation-loading live smoke. Why it bites: a select that leaves the soft-delete column out reads every row as live, so retired rows load as if they were not, with nothing failing; a read filter whose idea of live departs from the cell's makes loads and filters disagree on which rows exist.

### A versioned object's snapshot carries its version

On a table with the `versionColumn` option, every snapshot the unit of work records holds the version cell: `Orm/UnitOfWork/ManagedCellReader.snapshotShape` merges it from the stored row when an object is tracked (an aggregate's mapping never returns it), and `CommitApplier.applyUpdate` writes the next version into the snapshot once an UPDATE stands. `CommitPlanner.versioningOf` reads the loaded version from that snapshot, `versionOf()` and `expectVersion()` read the same cell for a caller, all three judging it through `Orm/Internal/VersionCounter`, and `SnapshotDiff` skips a version cell the write shape lacks, so an entity's absent version is not a change. Check: a new path that records or replaces a snapshot (tracking a loaded, inserted or upserted row, refreshing owned parts) takes it through `ManagedCellReader.snapshotShape`, and a new managed column joins `ManagedColumns` and `SnapshotDiff`'s rule. Why it bites: a snapshot without the version makes the next save's check compare against nothing, so every save of that object fails with `RepositoryDefinitionError` or `StaleEntityError`, though nobody else wrote the row.

### Identity-map answers read the record's retired flag

`RepositoryCore.lookUp` answers `find()` / `findOrFail()` from the identity map only when the view reads the held object's state (`readsRowRetired(record.isRetired)`): a plain view skips a retired object, `onlyTrashed()` skips a live one. The flag is set from the stored row's soft-delete cell when an object is tracked (`ManagedCellReader.isRetired`, in `trackLoaded`, `trackStored` and the inserted-row path) and by `CommitApplier.isRetiredAfter` when an UPDATE writes the column — a retirement, a restore, or the object's own change. Check: any new way to track an object, or to write the soft-delete column, sets `isRetired` from the cell it read or wrote, and is run against `RepositorySoftDeletes`. Why it bites: a stale flag makes `find()` hand a retired row back as live — into a response — or skip a live one and read it again as a second object.

### A chunk() walk's release captures tracking through an ALS

`Orm/UnitOfWork/TrackingCapture` runs each `chunk()` batch's hydration inside `TrackingCapture.around`, an AsyncLocalStorage kept in a `globalThis` box (`voltis.framework.TrackingCapture.storage`, deliberately absent from `FrameworkGlobalsReset`, like `SavepointScopeContext`); `UnitOfWorkState.trackLoaded` notes every entry it creates with `TrackingCapture.noteTracked`, the rows a batch's relations load included, and `release()` makes the identity map forget them before the next batch. Records stay, so a staged object still commits. Check: a new code path that creates identity-map entries while a read hydrates — another tracking call, a loader that bypasses `trackLoaded` — notes them too, or decides not to and says why; nothing outside the batch's own async work runs inside its capture. Why it bites: an entry the capture misses stays tracked for the rest of the request, so a long walk's memory grows again; one noted from outside the batch is forgotten while the request still holds the object, and a later `find()` builds a second object for the same row.

### A repository's declarations are checked before a read's first statement

`RepositoryCore.prepareRead` builds the repository's binding before `find()`, `findOrFail()`, `findMany()`, `all()` and `query()` send any SQL, and the binding is where the repository's own declaration checks run — `DuplicateTranslator.forRepository` and the tier's own binding (an aggregate's part checks); the managed columns (`ManagedColumnResolver`) are read off the table's options, which `TableDefinition` checked when `table()` ran. The checks judge a column through the schema's declaration facts, `ColumnDefinition.isFilledByDatabase` among them (a default, an identity, a generation, or `serial()` / `bigserial()`'s sequence), which `TableDefinition`'s version check and a pending entity id also rely on. Check: a new read entry point goes through `prepareRead`; a new column kind the database fills on INSERT sets `isFilledByDatabase`. Why it bites: a read that skips the binding lets a misdeclared repository pass every read over no rows, or outside a request scope, and fail only at its first write; a fill rule that misses a column kind refuses valid declarations — a `serial()` version, a new aggregate over a `serial()` key.

### Postgres truncates `application_name` at 63 bytes

The live tier tells backends apart by exact `application_name` matches against `pg_stat_activity` (`backendCount`, `backendStates`, the cases' own filters), with names set per case through the harness's `connectionTarget` and `connectionConfigEntry`, `withLiveManager`, hand-built managers and generated configs. Postgres silently truncates the name to 63 bytes. The harness refuses a name over the limit in `connectionTarget()`, `openConnection()` and `connectionConfigEntry()` (its read and write sides included), and keeps its own names under it: a file tag is at most 24 bytes. Check: a scheme that lengthens names stays under the limit, and a name built outside the harness (a hand-built manager's, a spawned child's) is measured in UTF-8 bytes too. Why it bites: a truncated name matches nothing, so a check that a count is zero passes whatever the server holds.

### A transaction owns its staged work and callbacks through the session's listeners

A staging belongs to the transaction open on its object's own connection (`transactionOnConnectionOf()`, via `Orm/Internal/TableConnection`), a callback to the innermost transaction. `StagedEntry.transactionSession` and the queued callback's session tag them; `UnitOfWorkState.applyStagingChange()` — the one path for every staging verb, `unstage()` included — registers a rollback-journal undo before each change and one drop of uncommitted work per session (`registerUncommittedWorkDrop()`), `discard()` registers undos for what it drops, and `TransactionSettler` runs `session.runCommitListeners(outcome)` on both COMMIT paths (acknowledged and lost) while the session's `runAllRollbackListeners()` drops them. Each retried attempt is a session of its own. Check: a new settlement path in the settler runs or drops the commit listeners as it does the rollback listeners; a new staging verb, or a new way to queue, goes through `applyStagingChange()` / `queueAfterCommit()` so it is tagged, undone and dropped — every verb has its own case in `UnitOfWorkTransactionOwnership`, which a new one joins; a change to which transaction a staging belongs to is run against the cross-connection cases there and the journal model check (`UnitOfWorkRollbackJournal`), which drives only `stage()`. Why it bites: an untagged change survives the rollback or the COMMIT, and a later commit writes it outside the transaction it belonged to; only a case driving that verb inside a transaction, on that connection, catches it, so a verb without its own case is unguarded.

### A unit-of-work callback is not a transaction hook

`UnitOfWorkState.queueAfterCommit()` queues a callback for the next `commit()` of the calling scope; inside a transaction it belongs to that transaction, and at its COMMIT a callback no `commit()` inside took is dropped and reported (`registerUncommittedWorkDrop`, `TransactionEndReporter`), never run. `TransactionSession.queueAfterCommitHook()` is the other primitive: scope-tagged, discarded with a savepoint or transaction rollback, run at the outermost COMMIT whether or not the unit of work committed inside. Check: work meant to run "once the transaction commits" — however the transaction's writes were made, builder writes included — goes on the session's hook queue (`TransactionScope.innermostActiveSession()`, which works with or without a request frame); work meant to run "after this unit of work's commit" goes on the callback queue. Why it bites: on the wrong queue, the work silently never runs inside a transaction whose writes skipped `commit()`, or runs after a rollback undid it.

### `DatabaseFrameworkModule.boot()` returns early unless the boot check ran

`boot()` returns before its later steps when `register()` failed, and again when the boot-check report is not `checked` — which it is not under `bootCheck: 'off'`, the default of every test fixture (`DatabaseFixtureDefaults`). Check: wiring that must exist on every boot goes in `register()` (or at the very top of `boot()`, before any return). Why it bites: wiring placed after the check exists in production and never in the feature tier, so the suite passes over a path production takes.

### Refusals written for their current callers

`TransactionSettledError` takes a `TransactionSettledWork` literal, and each literal has its own message speaking of a handle, staging or reads. `ManualTransactionOpenError` says an ORM write was requested. Check: a new caller adds a literal with its own message, its `DatabaseErrors` catalogue case and its `database/errors.md` row, or raises an error of its own. Why it bites: the reused class fits by type and states something false at runtime.

### What a `jsonb` column does with a bound value

Through the query builder, a JS string bound to a `jsonb` column is stored as a JSON string, never parsed as JSON text, and a JS `null` binds as SQL NULL, not JSON `null`. Objects and top-level arrays round-trip. The server refuses NUL in a value or a key with 22P05, which aborts an enclosing transaction; the value judge checks only well-formedness, so it does not refuse NUL first. An own `__proto__` key or a `constructor.prototype` shape is silently stripped on read, keys are reordered, and `-0` loses its sign. `Instant.toJSON()` reads `datetime.iso.precision` from config, so it throws before config exists, and its output changes with that setting. Check: a feature storing arbitrary data in `jsonb` binds values rather than text, refuses what the column would refuse or alter, and encodes temporal values with an explicit precision. Why it bites: double-encoded text reads back as a string with no error, and a path that never reaches Postgres, such as a sync queue driver, stays green while production fails.

### A builder's decode guards run before a module's row reader

`bigint().asNumber()` and the temporal column decodes throw inside the builder (`RowDecoder`) when a stored value is outside what they can carry, before the module's own reader sees the row. Check: a module that treats its rows as untrusted declares such columns raw (a plain `bigint()` reads back as a string; a time can be read as text or as epoch milliseconds) and judges them in its reader, as the queue does for `wait_ms`. Why it bites: one bad row makes every statement that reads it throw, where the module meant to refuse the row and carry on.

### Transaction placement has no after-commit hook for a write that joins

`DatabaseManager.transactionPlacementFor()` answers `none`, `joinable`, `after-commit`, `settled` or `manual-handle-open`. For `joinable` the write simply joins the transaction, and there is no public seam to run something once that transaction commits. An ambient transaction on the same connection name also outranks the `.write` pin, so nothing on `DatabaseConnection` escapes it. Check: a module that announces its writes (an event, a cookie, a log line) either refuses to write inside a transaction, or states that its announcement can precede a rollback. Why it bites: the event is delivered, and then the transaction rolls the write back.

## Events, Queue and Job

### A framework schedule entry goes on the default queue connection unless one is named

A `FrameworkJobQueue.schedule()` entry with no `connection` lands on `queue.default`, which is `sync` in the shipped config: there the entry never runs, every boot logs it, and `queue:stats` warns about it. The Queue live tier pins the exact framework entries per connection and the `queue:stats` output (`FrameworkJobs.test.ts`, `HistoryCommands.test.ts`). Check: a new framework job names its connection rule, says what happens on a `sync` connection, always registers the job class even when its schedule is skipped (a run queued earlier must still find its class), and lists those live files in its keep-green set. Why it bites: the job never runs for a default app with no error anywhere, or a new entry moves pins in another module's live tier, which CI does not run.

### A job's `failed()` hook holds only what was queued

`JobKernel` runs `failed()` on a fresh instance with a fresh `JobContext`, and for a job whose worker was lost no attempt ran in that process at all, so the hook has the payload and the error and nothing an attempt worked out. It can run twice when a lease is lost while it runs, and it never runs for a job an app's handler drops. Check: a framework job that reports its final failure (an event, a history row) reads everything it reports from the payload, treats the report as at least once, and names what it cannot know. Why it bites: a report planned around what `handle()` computed, such as a rendered subject, has nothing to read when the failure comes.

## Session

### The session has no payload cap

Nothing bounds what a request writes into a session; `flashInput()` drops never-flash names and files and refuses input that is not plain data (`SessionValueError`), but takes any size up to `http.maxBodySize`. Check: a framework path that flashes request input on its own account sets a byte budget, handles the session's refusal without an error-level log, and notes that it creates a session row for a visitor who had none. Why it bites: flashing input was a per-route choice, and an automatic path makes it reachable by any visitor.

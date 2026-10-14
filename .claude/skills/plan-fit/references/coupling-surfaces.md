# Voltis coupling surfaces — the map

The integration surfaces that have bitten implementation plans before. Each entry says what the surface is, where it lives, what a plan touching it must account for, and why it bites.

**Ground rules for using this map:** it tells you where to START looking, never where to stop — the blast-radius hunt must also search for surfaces this file does not know yet. Re-verify every claim below against live source before acting on it; file contents drift and line numbers rot, and a stale map entry confidently applied is worse than no entry. When a review discovers a new surface, add it here in the same pass (see "How to extend" at the bottom).

---

## 1. The framework-module array and its order pins

`src/modules/System/FrameworkModules.ts` — register/boot run forward, `shutdown()` runs in REVERSE array order, so array position IS teardown semantics (the TODO comments encode intended ordering, e.g. Queue drains before Database closes). **`System/tests/Integration/ShutdownLifecycle.test.ts` pins the reverse pass's endpoints by class identity, and its test titles/rationale comments name specific modules** — adding, removing, or reordering a module breaks the pin and falsifies the prose. Check: the pinned assertions, the test *titles*, and every comment counting modules or naming "first"/"last".

## 2. Reserved logging channels + the coverage scanners

`Logging/FrameworkChannels.ts` holds the reserved set. Adding a channel touches: `FrameworkChannels.test.ts` (a size assertion AND a "returns false for userland names" list that may use your new name as a negative example — invert/replace, don't delete), `FrameworkChannelCoverage.test.ts` (a sentinel list of channels that must be *actually emitted on* — add yours only alongside real emissions), and `docs/logging/index.md` (inline list, reserved table, and example snippets that may use your name as a userland example). Two scanner rules bind all new module code: every log call is literal `.channel("Name")` form, and bare `log().warn(...)` in framework source fails the suite. Reserving a name makes it a **userland boot error** — a breaking change to note.

## 3. The global-slot reset sweep

Every new `GlobalServiceSlot`/accessor registers its reset in `Testing/Internal/System/FrameworkGlobalsReset.ts` **in the same change** (alphabetical import; `GlobalServiceSlot.unsealBinds()` stays first; group the call with its concern). No test asserts this file's contents — the guarantee is convention-only, which is exactly why plans forget it and state leaks across test files.

## 4. Required-config blast radius

A module that fail-loud-validates a `config/*.ts` file (the `REQUIRED_*_CONFIG_KEYS` pattern) makes that file required for **every full-boot fixture**: the feature-tier committed bases (`tests/Feature/fixtures/` — `minimal-app` is the composition base; composed override-only scenarios inherit from it automatically), the standalone committed trees, and the module-tier bootable fixtures (`src/modules/System/tests/fixtures/*`). Leave deliberately-broken negative fixtures broken (verify their assertion still fires *before* the new validation runs). The Config module's own fixtures are loader inputs, not bootable apps — they don't gain the file. Also: the fail-loud table in `docs/deployment/config-and-env-in-production.md` must gain a row (and lose any "not yet validated" carve-out) — the framework-general rules make table sync mandatory, not optional docs work.

## 5. Channel duality — HTTP vs console lifecycles

Both kernels open `RequestScope` frames (HTTP per request; console per invocation, `runsInRequestScope = false` opting out — `serve` does). The asymmetries that bite: **one-shot console commands DO run the shutdown coordinator** — `Application.runFromCommandLine()` boots, dispatches, then awaits `shutdown()` and returns the exit code both shipped entrypoints (`main.ts` in the template and the example-app) hand to `process.exit` — so a resource a command acquires is released by a framework `shutdown()` hook or by the command itself, never by process exit; timers still `unref()`, because in-process `callCommand` callers and `bun test` never `process.exit` and an armed timer holds the event loop open; **non-serve boots have no io surface** and a WARN console-transport floor, so boot-time information flows through `log()` at levels that survive it; `Context` and `CommandContext` carry identical state maps, but OUT_OF_BAND frames have a bare `{}` channelContext — per-invocation state that must work on every channel belongs on a request-scoped service resolved through the frame's store, not on the channel context.

## 6. RequestScope resolution and the two facade lifetimes

The ambient resolve shape is `container.resolve(token, frame.requestScopedInstanceStore)` — a positional store argument; memoisation happens inside the resolver only for REQUEST_SCOPED registrations. Narrow `channelContext` by the `channel` string, never `instanceof` (class identity diverges across bundle copies). Singleton slots must never front request-scoped services; the hybrid pattern (singleton service guarding on `RequestScope.hasActiveFrame()`) is the sanctioned shape for process-wide-pool + per-request-state modules. Streamed responses keep their frame live until stream settlement; `streamedBodyEngine.onRequestSettled(...)` is the release-exactly-once seam for teardown that must outlive the handler.

`channelContext` has had no framework READER: only the two kernels write it (`HttpKernel`, `ConsoleKernel`), `RequestScopeFrame` types it as bare `object`, and `TEST` / `OUT_OF_BAND` frames carry `{}`. The first reader — the Database module's `StatementAnnotator` — sets the pattern every later reader must follow: narrow on `frame.channel`, read the context structurally through a type-only import (`Context` / `CommandContext`), never `instanceof` (class identity diverges across bundle copies), and treat `{}` as "no channel data" rather than a malformed frame.

Two facts bound teardown. `onRequestSettled` is the response broker's `onRelease`, which the server's buffered branch, its last-resort catch and a replacement body after a framework discard also trigger, so a listener must not assume its own stream caused the release: it receives the `ScopeOutcome` the stream ended the request with, and `completed` for a release the stream did not make (see surface 42). And `TEST` frames (`runInTestRequestScope`) and `OUT_OF_BAND` frames never dispose their store, so disposal listeners never fire there — a feature that reports or tears down on disposal states its behaviour for those frames.

## 7. DI registration rules and the accessor litmus test

A global accessor is only for consumers with **no wiring path** — if the consumer is wired or constructed by something wired, thread or resolve instead ("if I deleted the global, could the consumer still get the dependency?"). No framework file outside a module and the reset sweep imports another module's `Internal/Global*Accessor` — don't be the first. Registrations: explicit `typeName` string literals always; the `as unknown as ServiceConstructor<T>` cast is the documented bridge; factory params are `context: FactoryResolutionContext`, never named `container`; `register()` is sync, `boot()`/`shutdown()` may be async and take `(_container: ServiceContainer)`; publish slots BEFORE container registrations so later modules' hooks can use the facade.

## 8. The serve status box

`Console/Commands/ServeCommand.renderStartupBox()` is a hard-coded `BoxLine[]` — there is no status-line registry or hook. A module contributing boot lines extends it directly (the framework's existing style; only two `io.box` call sites exist). Every interpolated value originating outside the process — server version strings, error text, config values — passes through `io.sanitise(...)` at the render site. Check whether any test pins box content before assuming additive safety.

## 9. The shutdown coordinator

Fixed step sequence: http-drain → app-callbacks → userland-module-hooks → framework-module-hooks → container-dispose → logger-close. Hooks run continue-on-error with a whole-run watchdog that names the in-flight step and module `displayName` (which must therefore survive minification). Framework hooks run in reverse array order (surface 1). `shutdown()` may `log()` — the logger closes last.

## 10. Time conventions

Durations and age arithmetic use the monotonic clock (`performance.now()`) — never `Clock`. Wall-clock timestamps use the static `Clock.now()` facade per call; `Clock` must never be constructor-injected-and-cached (its own docblock forbids it — `freeze`/`travel` would go stale). Long-lived timers copy the `ServerInstanceRecorder` shape: `setInterval(...).unref()` in a nullable field, idempotent teardown, a public static default cadence, an optional constructor option documented as a test seam only.

## 11. Build validation

`bun voltis build --minify` is the canonical check for anything touching DI, module discovery, facades, routing, or reflection-adjacent code — and `bun run test:e2e:build` supersedes it where the example-app is touched (it builds AND boots the minified app end-to-end). A plan that changes example-app config, modules, or boot output must keep that harness green. Neither command type-checks: `bun build` strips types, and the root `typecheck` covers only the framework package. Type-check the example-app from `apps/example-app` with `bun ../../packages/voltis-framework/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` (the `.bin/tsc` shim needs `node`, which may be absent). Template-only files have no gate in place; check them in a scratchpad copy with `voltis/*` mapped to the framework source, the way `Testing/Internal/TypeScript/GeneratedStubTypeChecker` builds its projects.

## 12. Template ↔ example-app ↔ env sync

`packages/create-voltis/template/` is the canonical userland blueprint; the example-app mirrors it. A feature adding config or env surface touches, in lockstep: both `config/*.ts` files, both `env.schema.ts` files (module-specific vars `optional: true`), both `.env.example` blocks, and — for showcase-worthy features — an example-app demo per the example-app policy. Check for pre-wired stubs before creating files: export-map entries, empty `main.ts` barrels, and TODO-marked config stubs often already exist. The template is the structural blueprint, not a content lock: shared *bases* stay byte-identical across the two trees, while app wiring (`shared/Interface/Middleware/*`, `SharedModule.ts`) may differ. A template folder survives only through a file — git keeps no empty folders, and the `create-voltis` scaffolder copies `.gitkeep` and `.md` files as text — so a placeholder folder carries a `.gitkeep` or a one-line `README.md`.

## 13. Public-surface discipline

A module's `main.ts` exports only the deliberate userland API (facades, injection types, config shapes, errors, value types) — never framework modules, `Internal/` accessors, drivers, or plumbing. Empty barrels are tolerated in-tree for future modules. Check the plan names its export list explicitly rather than "export the module".

## 14. Docs that state contracts

Some docs are load-bearing: the deploy-contract fail-loud table, the reserved-channel list, doc lines that say "not yet built/validated". A change that falsifies such a line must fix it **in the same change** (doc-truth maintenance) even when the feature's own docs pass is deferred — a false contract claim is a bug, deferred docs are a policy. Distinguish the two explicitly in the plan. Helper docblocks and doc rows that state an absence ("nothing filters a retired row out of a query" on `softDeletes()`, "nothing updates `updatedAt`" on `timestamps()`) go false the day a feature starts doing it — grep for the helper's name when adding behaviour behind it.

## 15. Maintaining existing tests without weakening them

When a change legitimately moves a pinned behaviour, update the pin to the new *intended* behaviour — assertion, test title, and rationale comments together (a green test with a false title is still wrong). Never delete coverage, soften an assertion, or skip a test to get green; test names/comments must stay durable (no references to this plan, review, or conversation).

A title or rationale comment that names the class an error CURRENTLY resolves to goes false the moment a subclass is introduced, while the assertions stay green — `toBeInstanceOf(BaseClass)` and a SQLSTATE check both hold for the subclass. The shipped example: `PgErrorTranslator.test.ts`'s "a statement timeout (57014) … stays a query failure" and the matching live case in `PostgresDriverSession.test.ts`, both true only until `StatementTimeoutError` exists. Whenever a plan adds a subclass, grep test titles and comments for the base class's name and retitle in the same change.

Moving a fixture can remove the bait it exists to plant. `Console/tests/Unit/CommandSourceDiscoverer.test.ts` writes `Application/Commands/…/*Command.ts` precisely so a broad `Commands` or `*Command.ts` scan fails; a folder rename keeps the old bait and adds the new file beside it, rather than moving the bait away.

## 16. Database module surface pins and containment scans

`src/modules/Database/tests/Unit/` pins the module's surface mechanically, and several pins are **scans**, so a change trips them without naming any test: `DBFacade.test.ts` auto-enumerates `DatabaseConnection.prototype` against the `DB` statics both ways (a public method must land on BOTH classes in one change; new private prototype methods join `INTERNAL_PROTOTYPE_MEMBER_NAMES`; helper statics on `DB` are rejected by the inverse sweep); `ExportSurface.test.ts` pins the sorted value-export list, the as-const unions member-for-member, type-only absence assertions, and an internals deny-list; `DatabaseErrors.test.ts` directory-scans `Errors/*.ts` against its catalogue (filename must equal className); `ShippedConfigParity.test.ts` byte-compares template ↔ example-app `config/database.ts`, so shipped-config edits must be byte-identical in both files; `ShippedRepositoryParity.test.ts` does the same for `shared/Infrastructure/Persistence/Repository.ts`, and pins each tree's `Schema/` present through an empty `.gitkeep`, with nothing else in the template's; `TargetRedactionContainment.test.ts` greps raw file text **comment-blind** for `.password` / `ResolvedConnectionTarget` / `postgres://${` across non-test Database source, so even docblocks must avoid those substrings. Separately, the PR template mandates `bun run test:database:live` for any PR touching the module — a plan's verification cadence must run it even when no live tests change.

## 17. The Database transaction session's serialised queue

`Transactions/TransactionSession.ts` serialises every statement on the session's held connection through one promise chain (`enqueue`); `guardStatement` gates each enqueue on the session's state, `settleWith` composes the terminal `COMMIT` / `ROLLBACK` as a queued link, and `TransactionRunner.runSavepointScope` composes `RELEASE` / `ROLLBACK TO` the same way. Anything that HOLDS the session's connection beyond one statement — a server-cursor stream, a future `COPY` or `LISTEN` consumer — must join that queue (its open and every read enqueued, so the one-statement-at-a-time invariant survives) and must be closed BEFORE the control statements, or a consumer awaiting a queued statement deadlocks behind the holder; a close that fails must mark the connection dead, because a possibly-in-transaction connection can never return to the pool. `Internal/DatabaseRequestState.ts` runs its leak nets from ONE disposal listener; the sweeps are fire-and-forget but enqueue on the same session, so the order they are initiated in is their queue order.

## 18. Overloaded builder terminals and the `*.types.test.ts` derivations

`ReturnType<…["paginate"]>` over an overloaded method resolves the LAST call signature, so a shape pin derived that way silently re-targets the moment a terminal gains a second overload. Derive every overloaded terminal's shape from a call expression per overload — a never-called function that calls it — and pin `Awaited<ReturnType<typeof thatFunction>>`. Check `Database/tests/Unit/Query/Types/*.types.test.ts` whenever a terminal grows an overload.

## 19. Error `code` literals and subclassing

A family subclass that pins `code` with `as const` cannot be subclassed with a new code — the subclass's literal is not assignable to the base's. Widen the base to a `Types/<Family>Code.ts` union (the `QueryExecutionError` / `DatabaseQueryFailureCode` shape), narrow in each subclass, export the union type-only from the barrel, update the errors page's code cell, and keep the catalogue's code-uniqueness pin green.

## 20. Error-body content negotiation

`DefaultExceptionHandler` renders `{ code, message, errors? }` as JSON only when `HttpRequest.wantsJson()` — an `Accept` ranking JSON, or the XHR header; a bare `fetch()` sends `*/*` and receives the HTML error page, and the JSON `message` is status-prefixed. Any test, harness or verification step asserting a framework-rendered error body sends `Accept: application/json`; route-rendered JSON is unaffected.

## 21. Framework-wide source scans auto-enrol new modules

`DebugSqlContainment`, `ControlByteContainment` (`.ts`, `.json` and `.md` alike), `PgImportContainment` and `FrameworkChannelCoverage` walk all of `src/modules`, not just Database — a new module is scanned the moment its directory exists. Adversarial strings stay escapes, log calls stay literal `.channel("Name")` on a reserved channel, and pg / debug-render imports stay contained. Surface 16 reads as Database-only; it is not.

## 22. Public entry points enumerated outside code

`.claude/rules/voltis-userland-app-structure.md`'s framework-API table lists every `voltis/*` subpath in the framework `package.json` `exports` map. Only Server (`ServerPublicApi.test.ts`) and Pagination (`ExportSurface.test.ts`) pin their own `exports` entry with a drift guard. A new entry point touches the rules table (the PR template's rules-sync line) and should ship a guard of that shape; nothing enumerates the full set, so a missing row is invisible to tests.

## 23. Test-support docblocks that name config blocks

`Testing/Internal/**` helpers (`LiveTestSupport.ts`, `QueryBuilderTestServices.ts`) document which config blocks they merge or override. Moving a block between namespaces stales those docblocks and no test catches it — grep the helpers for the block name in the same change.

## 24. Helper defaults and "shipped default" titles (surface 15 extension)

When a test helper's DEFAULT changes (test settings defaulting to `Plain` while the shipped config is `encrypted`), titles that say "the shipped default …" go false while the assertions stay green. Audit titles for "default" as well as base-class names; a case that proves the shipped value builds it from the fixture defaults, never from the test helper.

## 25. Synchronous `register()` and cross-module settings

`FrameworkModule.register()` is synchronous and `ServiceContainer.resolve` is async, with no sync framework-singleton read — a module that needs another module's validated settings at register time re-reads the config tree (after its own validation, so its error contract is unchanged) and depends on array order in `FrameworkModules.ts`, which an order test must pin. Surface 1 covers the shutdown pins, not register-order dependencies.

## 26. Request-bound helpers on serialisable value objects

A class instance that carries a request-bound helper (a link builder holding the `HttpRequest`) must hold it non-enumerably — an ES `#field` — because `response.xml()`'s builder, inspectors and `toEqual` walk own enumerable properties and ignore `toJSON()`; a TS `private` field is an ordinary enumerable property at runtime and would serialise the whole request.

## 27. Helper files are named for their export, and the completeness pin carries floors

`Database/tests/Unit/HelperExportCompleteness.test.ts` requires every file under `Database/Schema/Helpers` and `Database/Query/Helpers` to be exported from `main.ts` as `export { <fileName> } from ".../<fileName>"`, both directions, exactly once — so a helper named `index()` must live in `index.ts`, and `MINIMUM_HELPER_COUNTS` is a floor that stops being one unless it is raised as helpers land. Check: the file name equals the export, the barrel line is verbatim, the floor is raised. Why it bites: the pin is a scan, so a new helper trips it without naming any test, and a stale floor passes silently. The scan covers only `Schema/Helpers` and `Query/Helpers` (`HELPER_DIRECTORIES`), so a new `Helpers/` folder elsewhere in Database is unguarded until the list is widened.

## 28. Bootless commands that import userland source

`schema:validate` is the one bootless command that imports userland source (`Console/SchemaValidation/SchemaSourceLoader`); the manifest reads command files through the AST without executing them, so no other bootless command can be broken by a userland file that needs a booted app. A bootless `import()` runs with no config tree, no `.env` and no bound facades, so an imported file that calls `config()`, `db()` or a facade at module scope throws — the loader classifies those through `BootlessAccessErrorSignatures` as the `import-needs-application` finding, distinct from a broken declaration. Check: a new bootless command that imports userland files reuses that classification rather than reporting the raw error. Why it bites: the raw error blames the file's declarations for a bootless-tier limitation.

## 29. The column phantom state and the modifiers that construct rather than clone

`ColumnState` has literal constructors in `Database/Schema/Types/Fresh.ts`, `Database/Schema/Types/Override.ts`, `StateOfCell` in `Database/Query/Builders/Types/NamedQueryColumns.ts`, and the spelled-out return types of `idPrimaryKey()` and `uuidPrimaryKey()`; its shape consumers are `InsertOf`, `UpdateOf`, the insert and update shapes in `WriteValues`, the required-keys derivation, and `WritableKeys` — the one reader of `generated`, which every write shape and `WriteScope` go through. A new phantom field lands in all of them or the shapes drift silently. Runtime facts travel through `ColumnDefinitionPatch`, `currentPatch()` and every `cloneWith()`, but `array()`, `oneOf()`, `encrypted()`, `collate()` and `configuration()` construct fresh definitions and carry only what they are told. A new family class must also be registered in `WithState`'s `FamilyDeclaration`, or the shared modifiers type it as the base class. Check: every literal constructor, every consumer, every constructing modifier, and the family registration. Why it bites: a dropped fact or a missing field fails no test and no type check.

## 30. Console reaches into Database through pure classes, never `Internal/`

`Console/Commands/ServeCommand.ts` imports the module-root `DatabaseManager`; the schema tooling (`Console/SchemaValidation/`, `SchemaValidateCommand`, `TableCreateCommand`) imports pure `Database/Schema/` classes and types — `SchemaRegistry`, `SchemaValidator`, `TableReference`, `TableDefinition`, `EnumColumnDefinition`, the finding types — and `SchemaDefinitionError`. Nothing in Console imports any module's `Internal/`, and `Database/Internal/` holds connection, config and routing wiring with no filesystem I/O. Check: a console feature that needs discovery or loading keeps that code in a Console support folder (`Console/Manifest/`, `Console/SchemaValidation/`) and imports only pure Database classes. Why it bites: the module-pattern rule discourages deep imports into another module's internals, and `Database/Schema/` is contractually pure, so I/O has nowhere honest to land inside Database.

## 31. The e2e build harness probes the example-app's demo table declarations

`apps/example-app/scripts/e2e-build-smoke-test.ts` boots the minified example-app and asserts the query-builder demo's compiled declarations, statement text and bind counts against `demoUsers` / `demoTeams`. Check: any edit to an example-app schema declaration or demo route runs `bun run test:e2e:build`, never just `bun voltis build --minify`. Why it bites: a declaration change can pass every unit tier and still change the compiled text the harness pins.

## 32. Database already reaches Validation at runtime, through Pagination

`Database/DatabaseManager` and `Query/Builders/SelectQueryBuilder` import `Pagination/Request/PaginationRequestReader`, which imports Validation's `v`, `ValidationException` and message helpers — so the `voltis/database` barrel, `DatabaseManager`, `DatabaseConnection` and `QueryBuilderFactory` all lead back into `Validation/Fields`. Check: any Validation code that needs the Database module imports only files with no path back (`Database/Helpers/db`, the error classes, `Schema/TableReference`, the expression classes, `Query/Helpers/and`), takes the manager, connection and builders `import type`, keeps every such import in one seam class, and pins it with a boundary scan in the style of `Validation/tests/Unit/DateTimeFieldParserBoundary.test.ts`. Why it bites: the cycle loads today only because `v` builds its fields lazily; one top-level use inside the loop fails depending on which module loads first. `Validation/tests/Unit/DatabaseRowProbeBoundary.test.ts` walks the transitive runtime imports of the probe's Database files, and `Expression` reaches the grammar through `QueryGrammarResolver` — so build-time logic added to the grammar is walked from Validation; keep it in the builders.

## 33. A caught server error does not rescue the caller's transaction

Any failed statement aborts the Postgres session: `Transactions/TransactionSession` marks it aborted, every later statement throws `TransactionAbortedError`, and a callback that returns normally is rolled back by `TransactionSettler` and rejects. Check: code that queries on a caller's behalf — a validation rule, a helper, an existence probe — never catches a server error to turn it into an ordinary outcome; it validates the value in JavaScript against the column's domain first (read from the column definition's recorded `sqlType` / `declaredDecode`) and lets server errors propagate. Why it bites: the catch looks like containment and passes every test outside a transaction, while inside one the caller's transaction is already doomed and the next statement becomes a 500.

## 34. `ValidationContext` is rebuilt as literals

`Validation/Contracts/ValidationContext` is exported, created once per run in `SchemaValidator.runWithMessages` (which every validation entry point passes through), and rebuilt as fresh object literals for nested schemas (`SchemaValidator`) and array items (`Fields/ArrayField`); test helpers (`ComparisonRules.test.ts`, `ValidationHelpers.test.ts`) build literals too. Check: a new member is required rather than optional, created in `runWithMessages`, and carried by spreading the parent context at both rebuild sites and in the helpers. Why it bites: an optional member missed at one rebuild site is silently dropped for exactly the nested and array values that exercise it.

## 35. Validation schemas are built once, before the request is in reach

A `RequestValidation` builds its `schema()` once per instance with no access to the request — `HttpRequest.validate` constructs the class bare — and for form bodies and console argv it is built before `prepare()` runs (JSON bodies build after). Check: a feature whose rules need per-request values (a route id, the current user, a tenant) states that those values are captured when the chain is built, so the schema is written inline where they are in scope, and never takes them from the payload. Why it bites: a value stashed in `prepare()` works for JSON posts and arrives `undefined` for form posts and argv, silently changing what the rule checks.

## 36. Statement assembly on the query builders

The select, update, delete and merge builders each keep the node they were given privately (`rawNode`) and expose `node`, the statement as it runs: the raw node passed through `Query/Builders/Internal/SoftDeleteAssembler` (the soft-delete read filter), built once and memoised per builder instance (the insert builder takes its select already assembled, through `toSelectNode()`) because CTEs match their references by object identity (`PostgresQueryGrammar.declaredCteFor`, `recursive()`'s self-reference). Every outward read goes through `node` — `compile`, `statementNode`, `toSelectNode`, `toNamedQuery`, `single`, the template splice, every terminal, `count`, `exists`, `stream`, `keysetContext`, `projectedAs`, `first()`, `combine`, and the write node a write builder hands to `ReturningQuery.over` (so `returning()` and `as()`); derivation (`where`, `join`, `limit`…) and the unrestricted-write guards read `rawNode`. The grammar refuses an `ON` on a cross join. Check: a new clause method derives from `rawNode`; a new outward read uses `node`; anything else injected at build time joins the assembler, never the grammar (surface 32). Why it bites: an outward read of the raw node silently skips the filter — `execute()` filters while that path does not.

## 37. Module boundary scans are comment-blind text scans

`Console/tests/Unit/ConsoleModuleBoundary.test.ts` fails on the text `@voltis/modules/Http` anywhere in Console source, and `Pagination/tests/Unit/PaginationModuleBoundary.test.ts` fails on `@voltis/modules/Pagination/` anywhere in Http source — value imports, `import type` lines and docblocks alike. Check: a type an Http or Console file needs from the banned module is reached structurally or through a module both may import (Container), and comments name the concept, not the path. Why it bites: a type-only import or a path in a docblock trips the scan, and the fix is a placement decision, not an edit.

## 38. Database reaches Http and Console at runtime

`Database/Query/Builders/SelectQueryBuilder` imports `Pagination/Exceptions/InvalidCursorException`, which imports Http's `HttpException`; Pagination's link builder imports `Http/Url`; and `Query/Builders/StatementBuilder` imports `Console/Io/ControlCharacterSanitiser`. Check: the first Http→Database or Console→Database runtime edge (a base class calling into the ORM) goes through one seam file whose only runtime import is a slot accessor with no path back; the engine, builders and option types stay `import type`, and the seam is pinned by a transitive boundary scan in surface 32's shape. Why it bites: a value import of anything heavier closes a module-level cycle that loads or fails depending on import order.

## 39. The two action invokers

`ControllerActionInvoker` is built once per `HttpKernel` and `ConsoleCommandInvoker` once per `ConsoleKernel`; per-request data reaches them only through the kernel's per-request closure or `ConsoleCommandInvocationOptions`, and their test harnesses construct and call them directly (`ControllerActionInvoker.test.ts`, `ConsoleCommandInvoker.test.ts`, `ConsoleCommandDependencyInjection.test.ts`). A controller's or command's own exception handler renders a throw before the kernel's catch sees it. Check: per-request state threaded into an invoker changes its call signature or options type, and every harness call with it; anything that must learn a request failed is told by both the kernel catch and the invokers' handler layer (the scope outcome recorder is the shipped example, surface 42). Why it bites: a new `invoke()` parameter breaks dozens of literal harness calls, and a failure a controller-level handler rendered looks like success to the kernel.

## 40. Http error placement

Http keeps mechanism errors in sub-feature `Errors/` folders (`Cookies/`, `Headers/`, `Streaming/`, `TrustedProxy/`, `Routing/`…). Multi-error families share an abstract base extending `Error` with `abstract readonly code` (`CookieError`, `HttpHeaderError`, `HttpStreamingError`); single-error folders extend `Error` directly (`NonCloneableTransformResultError`, `GroupSecurityHeadersOptOutError`) with an `http-`-prefixed kebab code. Check: a new Http error names its folder, base and code in the plan, and extends `Error`, never `HttpException`. Why it bites: `DefaultExceptionHandler` renders an `HttpException`'s own message to the client and skips logging below 500, so a programmer error built on one either blames the client and never reaches the logs, or leaks its internal detail into the response; a plain `Error` is logged in full and answered with a generic 500.

## 41. Savepoint scopes own the transaction while they are open

`TransactionSession` keeps the stack of open savepoint scopes, and `Transactions/SavepointScopeContext` (an ALS map keyed by session) tells it which scope a caller's async code runs in. While a scope is open, a statement, a stream's first pull or a new scope from outside it is refused with `SavepointScopeConflictError` — except beside the unit of work's flush, a scope opened only through `TransactionRunner.runFlushScope`, where that work waits for the flush to end (`SavepointScopeFrame.waitUntilEnded()`) and then re-enters the door under the rules as they then stand. A scope may not finish with one still open inside it, nor the transaction commit with one open; and hooks and rollback listeners are tagged with the scope that registered them, so a scope's rollback settles exactly its own. Check: framework code that runs work on a transaction from a concurrent branch — a loader, a background step — runs inside the scope it belongs to, or after that scope has ended; nothing inside a flush awaits work outside it (it runs only its own statements; `toRow()` runs at plan time, callbacks after the commit, the single-flight wait before the scope opens); a participant registers a listener from the scope whose work it undoes (for a flush, the code that called `commit()`, after the flush's own scope has released), and before it changes the state the listener undoes — a registration from a scope that has already rolled back is refused like its statements. Why it bites: under `Promise.all` the refusal turns a sibling's statement beside a user scope into an error at the call; an await on outside work inside a flush deadlocks the waiting work and the flush; and a listener registered from the wrong scope runs on the wrong rollback.

## 42. Scope outcomes: one recorder per invocation, disposal states it

`RequestScopedInstanceStore.dispose(outcome)` takes a required `ScopeOutcome` (`Container/Types/ScopeOutcome`), and its disposal listeners receive it. Each kernel creates a `ScopeOutcomeRecorder` per request or command and disposes the store with what it saw; the first failure recorded wins. Writers today: the kernel catches, the pre-aborted dispatch, the HTTP kernel's route-handler wrapper (any throw leaving the handler, recorded before middleware can swallow it), the controller and command invokers' handler layer (a throw it renders never reaches the kernel), and a pending stream's settlement (`StreamedResponseBody.onRequestSettled`). Aborts are classified in one place, `Http/ExceptionHandling/RequestAbortClassifier` (client abort → `disconnected`, the shutdown sentinel → `shutdown`). Check: a new place that sees an invocation fail records through the invocation's recorder and classifies aborts through the classifier; a new disposal listener reads the outcome rather than guessing; a test that disposes a store states an outcome. Known gap (VOLT-579, post-MVP): a middleware's own throw that an outer middleware swallows around `next()` ends `completed`. Why it bites: a failure recorded nowhere makes an abandoned scope look completed, so request-end reporting (the unit of work's "staged but never committed" warning) fires on work dropped on purpose, and an abort classified twice reads as two different causes.

## 43. The unit-of-work slot, its gateway and the per-scope state

The engine (`Database/Orm/UnitOfWork/UnitOfWorkEngine`) is one process-wide instance on `Database/Internal/GlobalUnitOfWorkEngineAccessor`, bound in `DatabaseFrameworkModule.register()` right after the manager's slot, never container-registered, and reset in `FrameworkGlobalsReset`. It is built with the container, which its commit executor uses only to resolve the request's `DatabaseRequestState` for the open-manual-transaction refusal, and with settings read from `database.orm` and `database.transactions`, whose `afterCommitHookFailure` its callbacks follow. It keeps no request's state, but it does hold the persistence registry, which is weakly keyed by object across every request. Each request scope's state lives in that scope's instance store under `voltis.framework.UnitOfWork.state`, created with no await between lookup and registration, and its disposal listener closes over the state (the store clears before listeners run). The application bases reach the engine only through `Database/Orm/UnitOfWork/UnitOfWorkGateway`, whose runtime imports stop at the slot accessor, `RequestScope` and `UnitOfWorkUnavailableError`; everything else it names is `import type`. Check: Http and Console import the gateway, never the accessor or the engine; the "outside any scope" test is `RequestScope.currentFrame() === null`, never `hasActiveFrame()`; nothing awaits between reading and creating a scope's state. Why it bites: a heavier gateway import closes the Http → Database → Pagination → Http runtime cycle; `hasActiveFrame()` would turn a late `commit()` from an ended request into a silent no-op instead of `scope-ended`; an await inside state creation could give one request two units of work.

## 44. Database reaches Domain internals through one bridge

`Database/Orm/Internal/DomainBridge` is the only Database file that imports `Domain/Internal/` (`StructuralEquality` for value comparison, `EntityIdentityProtocol` for assigning and clearing database-generated ids); Domain imports nothing from Database. Check: new ORM code compares values and assigns identities through the bridge, and Domain types (`EntityKey`, `EntityIdentityCarrier`) are imported from `Domain/Types/`, never from `Domain/Internal/`. Why it bites: a second importer spreads Domain's internal protocol across the module, and a Domain → Database import would close a cycle between two modules meant to stay one-directional.

## 45. Snapshots copy what the equality judge compares by content

`Database/Orm/UnitOfWork/WriteShapeSnapshot` takes every snapshot the unit of work later compares an object against, copying arrays, plain objects and `Uint8Array`s so nothing in a snapshot changes with the object; `Domain/Internal/StructuralEquality` (reached through `DomainBridge`, entry 44) compares exactly those kinds by content, and everything else by `equals()` or identity. Check: a new place that records or refreshes a snapshot (the commit's apply, tier-2 hydration) goes through `WriteShapeSnapshot.capture`; a kind `StructuralEquality` starts comparing by content is copied by the snapshot too, and a kind the snapshot copies is compared by content. Why it bites: a cell shared with the object compares equal to itself after an in-place edit, so the change is silently never written; a cell copied but compared by identity never compares equal, so every commit rewrites it.

## 46. A commit's write order reads the schema's foreign keys

`Database/Orm/UnitOfWork/WriteOrder` orders a commit's writes from the foreign keys of the tables it writes: `TableDefinition.foreignKeys`, each key's `target()` thunk (called at the first commit that writes the table, then cached per definition), `ColumnOwnership.ownerOf` on the first target column to find the referenced definition, and `deferrable` (`initially deferred` keys order nothing). Tables are compared by `TableDefinition` identity, so an `alias()` reference's columns resolve to their table. Check: a change to how a foreign key records its target, or to which references `ColumnOwnership` registers, keeps `WriteOrder` able to find the referenced table; a new deferrability state is classified there; `CommitPlanner` stays the only caller. Why it bites: a target the order cannot resolve orders nothing, so a parent row can be written after its child and the INSERT fails on the foreign key at the database instead of being ordered correctly.

---

## How to extend this map

Add a surface when a plan-fit review (or a post-merge surprise) reveals coupling this file did not predict. Keep entries in the house shape: **what it is, where it lives, what to check, why it bites** — three to six lines, no line numbers (they rot; name files and symbols instead), concrete enough that next quarter's reviewer finds the landmine without re-deriving it. Prune entries that stop being true rather than letting the map lie.

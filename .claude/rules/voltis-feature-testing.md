# Voltis Feature Testing Rules

Feature tests are the framework's **top test tier**, above Unit and Integration. They are **black-box**: they boot the assembled framework through its public API and drive it from the outside — a real HTTP request in, a real `HttpResponse` out; a real `Application.boot()` over a mock app — asserting the framework's **external surface**, not any one module's internals.

Companion to [Internal testing](./voltis-internal-testing.md) — read that for Unit/Integration structure, fixtures, and runner conventions.

## Why feature tests are global

A feature test crosses Http, System, Container, Server and ExceptionHandling at once and is owned by **none** of them — filing it under a single module would misrepresent its scope. Unit and Integration stay module-local (they test a module's own internals or collaborators); only the feature tier is global.

## Location

- All feature tests live in `packages/voltis-framework/tests/Feature/` — a top-level root, **sibling to `src/`**.
- **Never** inside a module's `tests/`, and **never** in `src/modules/Testing/Internal/` (that is source/helper code, not a test root).
- Feature test files use the **`*.feature.test.ts`** suffix — the marker for the global black-box tier, distinct from the module-local `*.test.ts` used by Unit and Integration. It still ends in `.test.ts`, so the Bun runner discovers it identically. Harness / support code under `Support/` that is itself unit-tested keeps the plain `*.test.ts` suffix — `*.feature.test.ts` is reserved for genuine black-box feature tests, not for unit tests of the harness.

## Structure — group by surface

Inside `Feature/`, group by the **framework surface** a test exercises (capitalised, like other category dirs), not by the internal modules it happens to touch. File each test under its primary surface.

```
packages/voltis-framework/
  src/                                  ← source + module-local Unit/Integration
  tests/
    Feature/
      Boot/
        ApplicationKernels.feature.test.ts    ← kernel register/boot lifecycle via Application.boot()
        ApplicationConfigBoot.feature.test.ts ← config wiring, env flow, fail-loud boot
      Http/
        RequestLifecycle.feature.test.ts      ← serve on an ephemeral port, real GET → HttpResponse
      Support/                            ← the harness (beside the tests, not Testing/Internal)
        FeatureApp.ts
        FeatureTestHarness.ts
        FeatureFixtureComposer.ts
        ConfigBootAppFixture.ts           ← one of the shared *AppFixture scenario compositions
      fixtures/
        minimal-app/                      ← the seed bootable app (required config floor + one module)
        config-boot/                      ← committed boot scenarios + overrides/ for composed ones
```

The `Http/` suite drives request → response through the booted server; it starts with the serve round-trip smoke above and grows as more of the HTTP surface is covered.

## A header for the reviewer

Every feature test file and every class in `tests/Feature/Support/` opens with the short reviewer's header the internal testing rules describe (*A header for the reviewer*): what the file is for, why it is needed, and what it tests or is responsible for, in a brief `/** … */` block of plain English.

## Entry-point discipline

Drive the framework the way a consumer does — `Application.boot()`, real requests — **not** by constructing internal classes. Reaching into internals turns a feature test back into an integration test; public-surface entry is what makes it a feature test.

## The harness (`tests/Feature/Support/`)

The harness lives **beside the tests it serves** — not in `Testing/Internal/` — and may import low-level helpers from there. Its classes:

- **`FeatureApp`** owns one app's lifecycle. `FeatureApp.boot(fixture, { kernels })` boots without a socket (use for boot/config assertions); `FeatureApp.serve(fixture)` also binds the HTTP server and exposes `baseUrl` + `fetch(path)`; `shutdown()` stops the server and removes the fixture's `storage/`. `FeatureApp.adopt(app, fixture)` registers an externally-constructed app for teardown — for tests that must construct and boot the app themselves (e.g. to assert state between construction and `boot()`).
- **`FeatureTestHarness`** provides `installIsolation({ envVars })` and `fixturePath(name)`.
- **`FeatureFixtureComposer`** is the feature-tier binding of the shared `FixtureComposer` (`Testing/Internal/Fixtures/`): `compose(base, overrides)` returns the absolute root of a freshly composed app — see *Composed fixtures* below. Scenario compositions shared by several suites live beside it as `*AppFixture` classes (`LifecycleAppFixture`, `ShutdownSignalsAppFixture`, `ConfigBootAppFixture`, `UnitOfWorkAppFixture`, `EventsAppFixture`).
- **`LogFileReader`** reads back what an app logged as JSON lines to a file: `entries(path)` for the records written so far, and `entriesThrough(path, awaited, isAwaited)` to wait, bounded, until a record arrives and hand back every record up to it. The logger's stream writes on its own after a flush, so a suite that asserts on a record, or on the absence of one logged before it, reads through a record it knows comes after.
- **`SubprocessApp`** (in `Testing/Internal/Process/`, since the queue's process suites use it too) spawns a fixture's own `main.ts` as a real OS process, with the arguments a test gives it (`options.arguments`) and waiting for the readiness it names (`options.readiness`: the HTTP server line by default, a stdout fragment, or the spawn alone), for the tests only a separate process can prove (signal delivery, exit codes, the stderr narrative). Two contracts to know: `installTeardown()` guarantees no child outlives its test, with every exit wait **bounded** (a survivor fails loud naming its pid, never hangs the file); and the spawn is **hermetic** — the child gets only `PATH`/`HOME`/`TMPDIR` plus the explicit `options.env` overrides, so an ambient shell or CI variable never changes what a fixture boots. Corollaries: never hand-pin fixture env defaults per test (the fixture's `env.schema.ts` defaults already decide unset settings), and never set `Bun.env` expecting the child to see it — anything the child needs must go through `options.env`.

**Isolation is mandatory.** Booting mutates process-wide state (config tree, logger, hash / encryption managers, clock, validation registries, the global Application) and — once `run()` binds a listener — installs process-level `SIGTERM` / `SIGINT` handlers and `uncaughtException` / `unhandledRejection` listeners (a settled `shutdown()` detaches them, which the per-test `FeatureApp.shutdownAll()` teardown guarantees). A case about what an uncaught failure does runs the app as a spawned process through `SubprocessApp`, since the runner takes such failures in its own process. `installIsolation()` resets every global and snapshots/restores the named env vars around every test — call it once per `describe` block. This is what keeps each feature test independent, and what keeps the suite correct once the framework moves to a multi-worker request model after v1. If you ever find yourself adding cleanup for a new kind of process-level leak inside a single suite, put it in `installIsolation()` instead: every serve-based feature test has the same exposure.

HTTP feature tests bind an **ephemeral port** (a fixture's `app.port` defaults to `0`, so the OS assigns a free port — collision-free and parallel-safe) and drive the booted server over loopback:

```ts
FeatureTestHarness.installIsolation();

test("GET /hello returns JSON", async () => {
    const app = await FeatureApp.serve("minimal-app");
    const response = await app.fetch("/hello");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: "hello" });
});
```

## Per-test boot is the default — sharing is the escape hatch

A fresh boot per test (via `installIsolation`) is the default: while boot is cheap it costs little and guarantees isolation. Do **not** share a boot pre-emptively.

The escape hatch is for when boot becomes genuinely expensive — e.g. once a real Database module makes every boot pay a connection / migration cost. Then a group of **read-only** tests with **identical** inputs may boot once in a `beforeAll` and share the instance, trading isolation for speed. Reach for it only when a profile shows boot cost actually hurts — **never** for tests that mutate global state, use different fixtures / env, or assert a boot failure; those always need a fresh boot.

## Fixtures

- Keep fixture apps **minimal** — the required-config floor plus only what the test exercises, never a full app install. `minimal-app` (every required `config/*.ts` file + one module with one route) is the seed; the example-app's full structure is the wrong shape for a feature fixture.
- Boot fixtures through the **`Support/` harness** (`FeatureApp.boot` / `FeatureApp.serve`), not by hand — it owns boot, port-0 serve, and teardown.
- Feature tests own their bootable-app fixtures **locally** in `tests/Feature/fixtures/` — a coherent, complete mock app (the shape of `System/tests/fixtures/app/`).
- **Do not cross-import another module's `tests/fixtures/`.** Those are private fragments tuned for that module's own tests — they are not bootable apps, and coupling to them gives one fixture two masters and breaks both suites on change.
- Share genuinely reusable material through `src/modules/Testing/Internal/` — the sanctioned shared location — never by importing across module test directories. This applies to the harness itself: a `Support/` class another tier also needs (a spawned-process primitive, an app-boot helper) moves to `Testing/Internal/` and is bound here, the way `FeatureFixtureComposer` binds `FixtureComposer`, rather than being copied into a module's test file — see *Reuse before building* in the internal testing rules.

## Composed fixtures — state the delta, inherit the floor

`FeatureFixtureComposer.compose(base, overrides)` builds a bootable app at runtime: it copies a committed base fixture (almost always `minimal-app`) into a fresh temp directory, writes a generated `tsconfig.json` (below), then overwrites only the files the scenario varies. `FeatureApp.boot/serve/adopt` and `SubprocessApp.start` all accept the returned absolute root.

### When to compose vs when to commit

- **Compose** when a scenario is "the base app, but with this delta" — a config value, an env schema, an extra module. The committed footprint is then just the override files, and the scenario states only what makes it different.
- **Commit** when the **tree IS the scenario** — a deliberately broken app (`application-boot-app-missing-port`), or structure that the test exists to observe.
- **Commit — mandatory — when the test itself imports a class from the fixture tree** (to hand it to a kernel, resolve it from the container, or read its static state). Composition copies files to a new absolute path, and Bun treats each absolute path as a separate module instance: the class the test imported and the class the composed app loads would no longer be the same reference, severing the constructor identity that DI resolution and static-state assertions depend on. `input-transforms`, `shutdown-app`, and the `config-boot` lifecycle-order / register-visibility scenarios stay committed for exactly this reason.
- Composing is the **sanctioned option, never a mandate**: a genuinely distinct app whose files mostly differ from the base earns nothing from composition — keep it committed and browsable.
- **The decision is two-way.** A composed scenario converts back to a committed fixture the moment it crosses a commit line above — most commonly when a test newly needs to import one of its classes (identity coupling), or when accumulated overrides mean it is no longer "the base plus a delta". Materialise the composed shape as a committed tree (a copy of the base with each override file landing at its app-relative path), point the suite at the committed fixture name, and delete the override files — the unchanged suite is the proof the move was behaviour-neutral.

### Conventions

- **Override files are real committed `.ts` files** in an `overrides/` directory beside the fixtures, under the scenario's directory (`fixtures/<scenario>/overrides/`). Prefer `{ copyFrom }`; `{ inlineSource }` is reserved for genuinely generated content (a per-case matrix) and needs a reason. Resolve committed override files with `FeatureFixtureComposer.overridePath(fixture, relativePath)` — that template lives there once; never hand-roll the `fixtures/<scenario>/overrides/` URL in a suite.
- **Name variants of a base file descriptively** (`http-tiny-bracket-limits.ts`, `logging-console-debug.ts`, `app-drain-exceeds-timeout.ts`); **files the base does not have keep their app-relative path** under `overrides/` (`overrides/modules/Expand/…`, `overrides/main.ts`) so an added module stays browsable as a tree. Tiebreaker when scenarios sharing one `overrides/` directory need **different variants of the same added file**: the app-relative path can only serve one, so give the variants descriptive names instead (`env-schema-base.ts` / `env-schema-runtime.ts` in `config-boot`, beside single-variant `shutdown-signals-app/overrides/env.schema.ts` keeping the path form).
- **Every override file — path-form files included — starts with a `// Composed over \`minimal-app\` as \`<app-relative-path>\`.` header line.** The path names a file's destination, but only the header names the base the scenario composes over, so no file is exempt. Files that arrive by move rather than edit are the ones this most often catches — a move preserves bytes and silently skips content conventions — and `Support/OverrideHeaderConvention.test.ts` enforces the header over every `overrides/` tree, so a miss fails the suite instead of surviving review.
- **A composition used by one suite lives as a helper in that test file; one shared by several suites becomes a class in `Support/`** (`LifecycleAppFixture`, `ShutdownSignalsAppFixture`, `ConfigBootAppFixture`, `UnitOfWorkAppFixture`, `EventsAppFixture`).
- **Cleanup is automatic** — `installIsolation()` and `SubprocessApp.installTeardown()` both remove every composed root after each test; never hand-roll removal. **When a suite installs more than one hook, registration order decides teardown order** (Bun runs afterEach hooks in registration order): install every process-teardown hook BEFORE `installIsolation()`, in need-the-root-alive order — `DetachedServerReaper.installTeardown()` (reads pid files inside composed roots), then `SubprocessApp.installTeardown()` (SIGKILLs children serving from composed roots), then `installIsolation()` last as the final sweep. A hook that removes a root before the processes inside it are dead inverts the whole contract.
- **A fresh composed root per boot also defeats Bun's per-absolute-path module cache**: committed fixture directories freeze their module-eval-time `env()` results on first import, composed roots never do — which is what lets a test drive one scenario with different env values per case, and lets destructive cases (delete a config file, then boot) mutate their copy without ever touching the committed tree.

### Alias resolution in composed roots

The framework's files import each other through `#voltis/*`, which the framework's `package.json` declares for its own files. A composed app lives outside the package, so those imports do not resolve from its files. The composer therefore writes a generated `tsconfig.json` into each composed root mapping `#voltis/*` to the framework's absolute `src/` path — Bun resolves `paths` from the imported file's nearest tsconfig, so the alias works natively for in-process boots and spawned subprocesses alike, and file contents are **never edited** (`#voltis/` inside a comment or string literal survives byte-for-byte; the harness unit tests pin this). Corollaries: composition bases must not carry their own `tsconfig.json`, and no override may target it.

**A committed fixture tree holds no file named `package.json`.** A file resolves `#voltis/*` through the nearest `package.json` above it, so one inside a fixture tree would stop the fixture's files, loaded where they sit, from resolving the framework's imports. A fixture that must be an app root, as the `server:*` commands and `dev` require, commits the file as `overrides/app-root-package.json` and composes it in as `package.json` (`DetachedServerAppFixture`, `UncaughtFailuresAppFixture`). `Testing/tests/Unit/FixtureTreesHoldNoPackageJson.test.ts` enforces it over both tiers.

### Adding a new required config file

Add it to `minimal-app` (and the other committed bases) once — every composed scenario inherits it. Only genuinely-committed fixture apps need touching individually, which is the main reason the composed form is preferred where it fits.

## Integration vs Feature

| | Integration (module-local) | Feature (global) |
|---|---|---|
| About | one module's collaborators | the assembled framework |
| Viewpoint | white-box | black-box, external surface |
| Entry | construct the module's classes | `Application.boot()` + real request |
| Home | `modules/<M>/tests/Integration/` | `tests/Feature/` |

Quick test: **construct classes directly and assert a module's collaboration → Integration; boot the framework and drive it from outside → Feature.**

## When to reach for a feature test

Feature tests are **opt-in by necessity, not the default tier.** When asked for a full test suite after a change, default to unit + integration — they own a change's logic. Add or extend a feature test **only** when the behaviour lives in the *assembled, external surface* that module-local fakes cannot reach: a real socket round-trip, boot ordering / fail-loud boot, cross-module wiring, or multi-boot isolation. Never duplicate an integration flow over the wire just to have a feature test — if a fake-kernel integration test already proves it, that is where it belongs. Grow the feature tier when the framework's public surface grows, not per change.

## Running

`bun run test:feature:all` runs the suite. Note: `test:all` runs the module-local suites under `src/modules/` and the release tooling's tests, so it does **not** include `tests/Feature/` — run feature tests via their own command, or with every other tier through `bun run test:full` (*When each tier is run* in the internal testing rules). It runs its files one after another, unlike the module-local suites: its files boot the same committed fixture apps and share their `storage/` folders, so two at once can remove what the other is using (*Parallel runs* in the internal testing rules).

Feature cases over the ~500ms threshold are gated behind `VOLTIS_TEST_SLOW` exactly like module-local tests (see *Slow tests* in the internal testing rules) and run via `bun run test:feature:all:slow`. CI's `/run-ci` always runs the `:slow` variants of both tiers, so gated feature cases stay covered by automation.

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
      fixtures/
        minimal-app/                      ← the seed bootable app (8 config files + one module)
        config-boot/                      ← per-scenario boot fixtures
```

The `Http/` suite drives request → response through the booted server; it starts with the serve round-trip smoke above and grows as more of the HTTP surface is covered.

## Entry-point discipline

Drive the framework the way a consumer does — `Application.boot()`, real requests — **not** by constructing internal classes. Reaching into internals turns a feature test back into an integration test; public-surface entry is what makes it a feature test.

## The harness (`tests/Feature/Support/`)

The harness lives **beside the tests it serves** — not in `Testing/Internal/` — and may import low-level helpers from there. Three classes:

- **`FeatureApp`** owns one app's lifecycle. `FeatureApp.boot(fixture, { kernels })` boots without a socket (use for boot/config assertions); `FeatureApp.serve(fixture)` also binds the HTTP server and exposes `baseUrl` + `fetch(path)`; `shutdown()` stops the server and removes the fixture's `storage/`. `FeatureApp.adopt(app, fixture)` registers an externally-constructed app for teardown — for tests that must construct and boot the app themselves (e.g. to assert state between construction and `boot()`).
- **`FeatureTestHarness`** provides `installIsolation({ envVars })` and `fixturePath(name)`.
- **`SubprocessApp`** spawns a fixture's own `main.ts` as a real OS process, for the tests only a separate process can prove (signal delivery, exit codes, the stderr narrative). Two contracts to know: `installTeardown()` guarantees no child outlives its test, with every exit wait **bounded** (a survivor fails loud naming its pid, never hangs the file); and the spawn is **hermetic** — the child gets only `PATH`/`HOME`/`TMPDIR` plus the explicit `options.env` overrides, so an ambient shell or CI variable never changes what a fixture boots. Corollaries: never hand-pin fixture env defaults per test (the fixture's `env.schema.ts` defaults already decide unset knobs), and never set `Bun.env` expecting the child to see it — anything the child needs must go through `options.env`.

**Isolation is mandatory.** Booting mutates process-wide state (config tree, logger, hash / encryption managers, clock, validation registries, the global Application) and — once `run()` binds a listener — installs process-level `SIGTERM` / `SIGINT` handlers (a settled `shutdown()` detaches them, which the per-test `FeatureApp.shutdownAll()` teardown guarantees). `installIsolation()` resets every global and snapshots/restores the named env vars around every test — call it once per `describe` block. This is what keeps each feature test independent, and what keeps the suite correct once the framework moves to a multi-worker request model after v1. If you ever find yourself adding cleanup for a new kind of process-level leak inside a single suite, put it in `installIsolation()` instead: every serve-based feature test has the same exposure.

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

- Keep fixture apps **minimal** — the required-config floor plus only what the test exercises, never a full app install. `minimal-app` (the 8 required config files + one module with one route) is the seed; the example-app's full structure is the wrong shape for a feature fixture.
- Boot fixtures through the **`Support/` harness** (`FeatureApp.boot` / `FeatureApp.serve`), not by hand — it owns boot, port-0 serve, and teardown.
- Feature tests own their bootable-app fixtures **locally** in `tests/Feature/fixtures/` — a coherent, complete mock app (the shape of `System/tests/fixtures/app/`).
- **Do not cross-import another module's `tests/fixtures/`.** Those are private fragments tuned for that module's own tests — they are not bootable apps, and coupling to them gives one fixture two masters and breaks both suites on change.
- Share genuinely reusable material through `src/modules/Testing/Internal/` — the sanctioned shared location — never by importing across module test directories.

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

`bun run test:feature:all` runs the suite. Note: `test:all` targets `src/` only, so it does **not** include `tests/Feature/` — run feature tests via their own command.

Feature cases over the ~500ms threshold are gated behind `VOLTIS_TEST_SLOW` exactly like module-local tests (see *Slow tests* in the internal testing rules) and run via `bun run test:feature:all:slow`. CI's `/run-ci` always runs the `:slow` variants of both tiers, so gated feature cases stay covered by automation.

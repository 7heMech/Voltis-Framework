# Voltis Internal Testing Rules

This rule applies only to **internal framework testing**, not userland testing.

Voltis internal tests are used to verify framework behaviour during development.

## Testing framework

- Use **Bun test runner** only
- Do not introduce additional testing libraries unless explicitly required
- Keep testing setup minimal and fast

## Testing location (module-local)

Tests must live inside their respective modules.

The release tooling and the `create-voltis` command are not modules, and keep their tests beside them: the release tooling's in `packages/voltis-framework/release/tests/`, and the command's in `packages/create-voltis/tests/`, which `test:create-voltis` runs alone. Both are plain `*.test.ts` files, and the scripts that run the module-local suites (`test:all`, `test:all:slow`, `test:all:serial`) run them too. The command's `tsconfig.json` maps `#voltis/*` to the framework's source, so its tests use the shared helpers in `Testing/Internal/`.

Structure:

src/modules/Http/tests/
src/modules/Database/tests/
src/modules/Session/tests/
src/modules/System/tests/

For sub-areas within a module:

src/modules/Http/tests/Routing/

### Naming rules

- Module and sub-module test directories must be **capitalized**
  - `Http`, `Routing`, `Database`
- Test files should match the component they test:
  - `DynamicRouteCompiler.test.ts`
  - `DynamicRouteMatcher.test.ts`

### Test file naming

All Voltis internal framework test files must use the `*.test.ts` naming format.

This naming convention must be used consistently across all module and sub-module test directories.

The one exception is the global **feature tier**, which lives outside any module and uses the **`*.feature.test.ts`** suffix to mark a black-box feature test. The suffix still ends in `.test.ts`, so the runner discovers it identically; the longer form simply distinguishes the global tier from module-local Unit and Integration tests. Unit tests of the feature harness itself (under `tests/Feature/Support/`) keep the plain `*.test.ts` suffix — only genuine black-box feature tests take `*.feature.test.ts`. See [Feature testing](./voltis-feature-testing.md).

## Test structure

Within each module:

tests/
  Unit/
  Integration/

- `Unit/` → focused component tests
- `Integration/` → module-level interactions

Do not mix unit and integration tests in the same directory.

Feature tests are a third, **global** tier — they do not live inside a module. They have their own rules: see [Feature testing](./voltis-feature-testing.md).

## Example structure

src/modules/Http/
  tests/
    Routing/
      Unit/
        DynamicRouteCompiler.test.ts
        DynamicRouteMatcher.test.ts
      Integration/
        RoutingFlow.test.ts

src/modules/System/
  tests/
    Unit/
    Integration/

## Fixtures

A **fixture** is a known filesystem input a test runs against — a `config/` tree, an `env.schema.ts`, a mock module directory the AST scanner walks, a mini userland app the kernel boots. A fixture may be **committed to the repo** (static) or **constructed at runtime in a temp dir** (dynamic); both are fixtures. They exist so that filesystem-driven components are exercised against real files instead of mocks.

### Choosing a filesystem-test pattern

Voltis has three sanctioned patterns for testing filesystem-driven code, plus the default of no filesystem at all. Pick by what the code under test actually does:

| The code under test… | Use | Where it lives |
|---|---|---|
| reads a **fixed input tree** and you assert how it is interpreted (config load, AST scan, full boot) | **static committed fixture** | `tests/fixtures/<scenario>/` |
| boots a **full app that differs from an existing base fixture only by a small delta** (a config value, an env schema, one extra module) | **composed fixture** — `FixtureComposer` from `Testing/Internal/Fixtures/` | committed override files beside the fixtures; the composed app in a temp root |
| **writes** to disk, does a **read/write round-trip**, or needs filesystem state that **cannot be committed** (a path that fails `mkdir`, a read-only dir, an occupied target, many cheap permutations) | **dynamic temp dir** | created at runtime under `tmpdir()`, nothing committed |
| asserts a **convention over the real framework source** (no banned import, every parser follows a shape) | **real-source scan** | reads the actual module tree, no fixture |
| operates only on **in-memory values** | **no fixture** — inline literals | the test file |

The fork that matters most: **a fixed input you read → static fixture; filesystem state you must create, write to, or break → temp dir.** You cannot commit "a path the process can't write to," so write-path and failure-mode tests are always dynamic.

### Composed fixtures (module tier)

`FixtureComposer` (`src/modules/Testing/Internal/Fixtures/`) copies a committed base fixture into a fresh temp root, writes a generated `tsconfig.json` so `#voltis/*` resolves there natively, and applies per-file overrides — so a boot-scenario variant commits only the files it changes instead of a whole duplicated app. It is the same mechanism the feature tier binds as `FeatureFixtureComposer`; the full compose-vs-commit decision, override conventions, and the **identity-coupling rule** (a fixture whose classes the test itself imports must STAY committed — composition would fork the class into a second module instance) live in [Feature testing](./voltis-feature-testing.md) and apply unchanged at this tier.

A module-local suite that adopts it binds its own instance for composing and owns its cleanup through the static registry:

```ts
const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-<module>-fixture-",
});

afterEach(async () => {
    await FixtureComposer.removeAll();
});

test("boots the scenario with one config value varied", async () => {
    const applicationRoot = await composer.compose("boot-app", {
        "config/app.ts": {
            copyFrom: fileURLToPath(new URL("../fixtures/boot-app/overrides/app-custom-port.ts", import.meta.url)),
        },
    });

    // …boot and assert against applicationRoot
});
```

A module whose boot scenarios vary only by config values should reach for composition before committing sibling app copies. **Adding a new required `config/*.ts` file then touches the base fixtures only; composed scenarios inherit it.**

### When to use a static fixture

Use a static committed fixture **only** when the component under test reads a fixed input tree, such as:

- config / env file loading (`Config`)
- AST source scanning of a userland module tree (`Container`)
- full `Application.boot()` over a userland app (`System`)

The input must be content that is clearer authored as real, browsable, version-controlled files than as runtime writes — a mock userland app with modules, config, and an env schema is the canonical case. If you need to **write**, **mutate**, or **break** filesystem state, that is the dynamic temp-dir pattern below, not a static fixture. If the component never touches the filesystem, use inline literals — most modules (`Http`, `Hashing`, `Encryption`, `Utilities`, …) correctly have no `fixtures/` directory at all.

**Isolate full-boot tests:** because a real `Application.boot()` mutates process-wide singletons (config tree, logger, hash / encryption managers, clock, validation registries, the global `Application`), a non-feature boot test must reset them in `afterEach` — the same state the feature harness's [`installIsolation()`](./voltis-feature-testing.md) clears — or the leak surfaces later as an unrelated test failing in another file.

**A boot leaks more than globals — release process-level registrations too.** `Application.run()` installs `SIGTERM` / `SIGINT` handlers with `process.on` (deliberately not `once`, so a repeat signal can force an exit), and beside them its `uncaughtException` / `unhandledRejection` listeners; a *settled* `shutdown()` detaches all four again. `ProcessTerminationListeners` (`Testing/Internal/Process/`) reads which of them a test bound, removes them in teardown, and delivers a signal or a failure through `process.emit`: the runner takes a real uncaught failure in its own process for itself, so an in-process test never throws one to reach the listener. A test that calls `run()` must therefore guarantee its app's shutdown settles (an `afterEach` teardown that awaits `shutdown()` for every booted app is the standard shape) — only a test that abandons a run app without a settled shutdown still owns removing the handlers itself. The same discipline applies to any other process-level or OS-level resource a boot acquires: a bound listener, a spawned child process, a temp directory, an open file handle. The rule of thumb: **if a test acquires something the process outlives the test with, the test owns releasing it** — assert nothing, but leave the process exactly as you found it.

### Location and casing

- Fixtures live in `src/modules/<Module>/tests/fixtures/`, a **sibling** of `Unit/`, `Integration/`, and any sub-module test directories. They are **not** nested inside `Unit/` or `Integration/` — a module's fixtures are shared across that module's Unit and Integration tests. Feature tests are **not** module-local and own their fixtures separately — see [Feature testing](./voltis-feature-testing.md).
- The `fixtures` directory name is **lowercase**. It is an asset directory, not a test-category directory, so the capitalisation rule for `Unit` / `Integration` / module dirs does not apply to it.

### One scenario per folder

- Each fixture is a **minimal, named, single-scenario** folder containing the smallest tree that triggers the behaviour — nothing more.
- **Do not share one mega-fixture across unrelated tests.** Split per scenario to prevent cross-test contamination — boot, env, and module-eval state can persist between runs, so a separate fixture per boot scenario is often mandatory, not just tidy.
- When a module has several fixture scenarios, group them under the component they exercise: `fixtures/config-loader/…`, `fixtures/env-schema-loader/…`, `fixtures/bootstrapper/…`.

### Naming inside fixtures

- **Scenario folders use kebab-case descriptive names** that say what the scenario is: `single-namespace`, `multi-namespace`, `invalid-env`, `no-config-directory`, `application-boot-runtime`, `application-boot-app-missing-port`.
- **A fixture that mocks a userland app mirrors real userland naming exactly** — because that is what the scanner / loader expects to find. Inside such a fixture: lowercase `config/`, `modules/`, `shared/`, `storage/`; PascalCase module directories (`Hello`, `Billing`, `Cycle`); lowercase config files (`app.ts`, `cors.ts`, `env.schema.ts`). The fixture should be indistinguishable from a real Voltis app of the same shape.
- **A fixture tree holds no file named `package.json`.** A fixture's files import the framework through `#voltis/*`, which resolves through the nearest `package.json` above the file, so one inside the tree would break those imports for a file loaded where it sits. A fixture that must be an app root commits the file as `overrides/app-root-package.json` and composes it in under its real name, as `QueueLiveApp.BASE` does. `Testing/tests/Unit/FixtureTreesHoldNoPackageJson.test.ts` enforces it.

### Referencing static fixtures from tests

Resolve static fixture paths relative to the test file with `import.meta.url` — never hardcode an absolute path:

```ts
const fixtureRoot = new URL("../fixtures/application-boot", import.meta.url);

function fixturePath(relative: string): string
{
    return fileURLToPath(new URL(`../fixtures/config-loader/${relative}`, import.meta.url));
}
```

### Example structure

```
src/modules/Config/
  tests/
    Unit/
      ConfigLoader.test.ts
    Integration/
      ConfigBootstrapper.test.ts
    fixtures/
      config-loader/                 ← grouped by component under test
        single-namespace/
          config/app.ts              ← mirrors real userland naming
        invalid-env/
          env.schema.ts
      application-boot/               ← one folder per boot scenario
        config/
        modules/Hello/               ← PascalCase mock module
        env.schema.ts
```

### Dynamic fixtures (temp dirs)

When a test must **write**, **round-trip**, or construct filesystem state that cannot be committed, build it at runtime in an OS temp dir and tear it down after every test. Conventions, matching the existing cache / discoverer / loader / logging suites:

- Create the root with `mkdtemp(joinPath(tmpdir(), "voltis-<scope>-"))`. Prefix every temp root `voltis-<scope>-` so a stray directory is traceable to its suite (`voltis-cache-test-`, `voltis-module-loader-`, `voltis-logdir-test-`).
- **Always clean up in `afterEach`** with `rm(root, { recursive: true, force: true })` (or the `*Sync` equivalents). A temp dir that outlives its test is a leak.
- Wrap file creation in a small local `writeFixtureFile(absolutePath, contents)` helper that does `mkdir(dirname, { recursive: true })` then `writeFile` — do not repeat the mkdir-then-write dance inline.
- Never write into the repo or `tests/fixtures/` at runtime, and never hardcode `/tmp` — always go through `tmpdir()`.
- The naming rules above still apply: files written to mock a userland app mirror real userland naming (`config/`, PascalCase module dirs, lowercase config files).

```ts
let tempBasePath: string;

beforeEach(async () => {
    tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-cache-test-"));
});

afterEach(async () => {
    await rm(tempBasePath, { recursive: true, force: true });
});

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}
```

Use this — not a committed fixture — for write/read round-trips (`DependencyMapCache`), discovery over constructed trees (`ModuleDiscoverer`, `SourceFileDiscoverer`), and failure modes such as a blocked `mkdir` or an occupied rotation target (`LoggerConfigurator`, `RotatingFileTransport`). When the same temp-dir helper appears across three or more suites, promote it to `Testing/Internal/` (see below) rather than copying it again.

### Reading the real source tree (drift guards)

A few tests deliberately read the **actual framework source** — not a fixture — to assert a convention holds, e.g. that a module never imports a forbidden internal path. Resolve the module root with `new URL("../../", import.meta.url)` and walk it with `readdirSync` / `readFileSync`. These are convention/drift guards, not behaviour tests: they have no fixture and must scan real files by design. Keep them rare, and name them so the guarded rule is obvious (see `DateTimeFieldParserBoundary`, which fails loud if the parser ever imports its banned prefix).

## Testing module (internal helpers)

Voltis may include internal testing helpers under:

packages/voltis-framework/src/modules/Testing/Internal/

This is for:
- shared test utilities
- small helper functions
- framework-level test support

Feel free to extend or improve internal helpers.

Do not place actual module tests here.

### Reuse before building — infrastructure is shared, set-up stays local

New test infrastructure is welcome, but the first move is always to look for what already exists and extend it. Most test work should be additive: a new suite reuses the harnesses, fakes and fixtures the tree already has, and only builds something new when nothing fits.

- **Set-up code belongs in the test file**: the `describe`'s own helpers, a `beforeEach` that binds a fake, a function that composes one scenario. That is a test's business and stays beside it.
- **Infrastructure is built to be shared, from the start.** A class that spawns a process, boots an app, fakes a driver, or holds a database — anything a second suite could plausibly need — never lives inside a test file. The feature tier's `tests/Feature/Support/` serves the feature tier; anything a suite in another tier or module also needs moves to `Testing/Internal/`, so every suite can use it and it is maintained from one place. That is the `FixtureComposer` shape: the primitive in `Testing/Internal/Fixtures/`, bound per tier (`FeatureFixtureComposer`).
- **Never duplicate a helper into a second test file.** When an existing helper does not quite fit, extend it or promote it; a copy with a few differences is two helpers to keep in step, which is the failure mode this rule exists to prevent.
- **Shared infrastructure carries its own unit test**, the way `Testing/tests/Unit/SubprocessApp.test.ts` covers `SubprocessApp`.
- **A missing capability is added to the infrastructure, never worked around in a test file.** When a case can't be written cleanly because a harness lacks something, such as reading an address a process prints, waiting on a signal, or building a fixture a way it needs, add that capability properly: designed as shared infrastructure is, on the class that owns the concern, with a case in its own unit test, and then used. A test file never parses a process's output by hand, copies a helper to change it, sleeps instead of waiting on a signal, or reaches into private state to get past a gap. Extend and reuse what exists wherever it genuinely fits, an option or a method on the class that owns the concern before a new class. A change of that size, or a fix to a helper that is wrong, is part of writing the suite and needs no permission. When the honest answer is a new piece of infrastructure, a new subsystem, or a wider improvement to how the suites work, surface it to the user as an option, with what it would take, rather than shrinking the need to fit what exists or building it unasked.
- **One fake database.** A suite that needs a `DatabaseManager` without a server builds it with `FakeDatabase` (`Testing/Internal/Database/`): the container, request state, config tree and fake driver wired once, every statement recorded with its connection, side and place in the open order, and a test's own scripts always beating the fake's answering layer. The validation rules run on its `FakeRuleDatabase` layer and the ORM suites on its `FakeOrmDatabase` layer, and the live tier's `withLiveManager` shares its wiring (`DatabaseManagerTestWiring`). A suite builds a manager by hand only when the manager's construction is what it tests, and says why.

### Proving something is collectable — `GarbageCollectionProbe`

A test that proves nothing keeps an object — a request's instances, a tracked row, a disposed store's contents — holds it only through a `WeakRef` and asks `GarbageCollectionProbe` (`Testing/Internal/Assertions/`), never a hand-rolled `Bun.gc()` loop. The runtime itself keeps recently used objects alive for a while: the collector's conservative stack scan keeps what the most recent work touched until later work of the same shape writes over it, and a JIT compilation keeps the values it has seen until the runtime installs it, which the probe has it do before each collection (a finished compilation is otherwise installed only when its function is next called, and held its values for up to twelve seconds in a run of the whole suite). So:

- **Repeat the work and ask about every run but the last**, through `earlierRunsStillHeld()`. A leak holds every run's objects and fails; a case asking about the only run can fail though nothing leaks, as the streamed-request collection case once did, in most macOS runs of the Http tree.
- **Hold to the end of the case whatever a leak would go through** — the kernel, the store, the engine, the registry — so the object can go only if that holder let go of it, and read it after the probe.
- **Give the case an explicit timeout above the probe's window** (ten seconds by default), so a leak fails on its assertion, not on the runner's timeout.
- **A heap snapshot is no substitute.** Bun's snapshots record no edge for a value held in a `Map` or a `Set`, so a leak through one would read as nothing holding the object.

## Test file design

- One test file per meaningful component or topic
- Avoid large, catch-all test files
- Keep tests grouped logically by feature or component

### A header for the reviewer

Every test file, and every piece of test infrastructure, opens with a short comment written for the person reviewing it. Reading it, a reviewer knows what the file is for and can check the file's structure without first reading its cases or its code to work that out.

The header is an addition. Every other comment a test file or a helper carries stays as it is: a method's or a helper function's docblock, the docblock of a class a test file declares for its cases (a stub, or an event or a job of its own), a case's own comments, a regression note, an example of the route a case drives, and a comment explaining an assertion.

- **What it covers:** a test file of any tier (unit, integration, live, feature), and test infrastructure: a shared helper in `Testing/Internal/`, a feature tier class in `tests/Feature/Support/`, and a fixture's own classes, such as a probe module's routes or listeners. It is not for framework or application code, whose docblocks follow the comment rules in the coding style.
- **Where it goes:** in a test file, after the imports and above the file's helpers and cases; in test infrastructure, as the class's docblock, in place of one written otherwise.
- **What it says, in this order:** what the file is for, why it is needed, and what it tests or is responsible for. It names the behaviour or the job in a few sentences, and leaves the detail to the cases and the code: it is not a list of every case.
- **How it is written:** a `/** … */` block, brief, in plain, direct English a reader takes in on one pass. It describes the file as it stands and stays durable, so it names no plan, checkpoint, review or conversation.

```ts
import { describe, expect, test } from "bun:test";
// …the file's other imports

/**
 * The link store's single use, against the statements it sends. A link
 * that worked twice would let a reset or a sign-in be replayed, so this
 * file pins that `use()` deletes the link in the statement that finds
 * it, and that the statement names the link's hash, its expiry, its
 * user and its address.
 */
```

A file that already has a header is updated when what it covers changes. A header that no longer matches the file misleads a reviewer more than no header does.

## Test execution (scripts)

Use simple package scripts for running tests.

The framework should support:

- running all framework tests
- running tests for a specific module
- running tests for a module including sub-modules
- running only a specific module (excluding sub-modules if needed)

Do not build a custom test runner or console abstraction.

**The Bun test runner never type-checks the files it runs** — a fully green suite can still hide type errors in test files. Finishing any change that touches TypeScript therefore includes a clean `bun run typecheck` (`tsc --noEmit`), not just a passing suite — see *Type checking* in the code-quality rules for the command and the type-clean test conventions. A change to a type an application can reach also includes a clean `bun run typecheck:declarations`, which checks the tests against the declaration files a release builds.

### When each tier is run

The suite has over 30,000 cases, and feedback while working has to stay quick. Every tier is valued equally; they differ in cost, so each is run when its answer is needed:

- **While working, the quick tiers, sized to the change.** `bun run test:changed` runs only the module-local files a change reaches through its imports (with a tsconfig of its own, `tsconfig.test-changed.json`, since `bun test --changed` follows a tsconfig path and not the `#voltis/*` entry in the framework's `package.json`), and `bun run test:<module>` runs one module where the root `package.json` has a script for it, such as `test:http`, `test:database` or `test:auth`; a module with none runs with `bun test --parallel src/modules/<Module>/tests` from `packages/voltis-framework`. Most runs are these. These scripts, `test:changed`, `test:all:serial` and `test:live` among them, are the repository root's.
- **At the end of a task, the quick tiers in full** (`bun run test:all`, `bun run test:feature:all`), with the type-check, `bun run typecheck:declarations` for a change to a type an application can reach, and the live tier of each module whose code the task changed.
- **At the end of a checkpoint, every tier,** the slow variants and the live tiers included (`bun run test:live` runs all of them at once).
- **`bun run test:full` is not a default, and its name is not a reason to run it.** Never reach for it because "full" sounds thorough, or to avoid working out which tiers a change needs. The sizing above is the rule, and it still applies every time: while working, run the tiers the change reaches; at the end of an ordinary task, run the quick tiers in full and the live tier of each module the task changed. Run `test:full` only when it has been worked out that every tier, every slow case and every live tier really must run, such as at the end of a checkpoint or as the last run before a merge, or when the user asks for it. It is one tool in the kit, kept so the whole gate is one command when the whole gate is wanted, and it takes several minutes.

  What it runs: the module-local suite and the feature tier, each with its slow cases, then every live tier (`test:all:slow`, `test:feature:all:slow` and `test:live`, one after another, stopping at the first that fails). It leaves out the type-check and the example app's build smoke, which stay their own commands, and it needs the database the live tiers use.

### Parallel runs

The module-local suites and the live tiers run their test files in parallel (`bun test --parallel`). Each file runs in a worker process with a fresh global object, so the process-wide state a boot sets (the config tree, the logger, the global slots) cannot pass from one file to the next. `bun run test:all:serial` runs the module-local suites in one process, for reproducing a failure that depends on the order of files.

A test file must therefore not depend on another file running before it, beside it or after it:

- **Write only to paths of its own:** a temporary folder from `mkdtemp`, never a fixed path or a committed fixture's folder, which a file running at the same time could be using.
- **Listen only on a port the OS chooses** (`0`).
- **A live file keeps to its own schema,** as *Live database tests* below requires; that is what lets the live tiers run their files at once.
- **A case that measures time or waits on a timer allows for a loaded machine:** files share the processor, so a fixed margin that holds when one file runs alone may not hold when ten do.

**The feature tier runs serially** (`bun run test:feature:all`). Its files boot the same committed fixture apps and share their `storage/` folders and the processes some of them spawn, so two of its files at once can remove or overwrite what the other is using. Making it parallel means giving each boot a folder of its own, which is left for after the MVP.

## Slow tests — the `VOLTIS_TEST_SLOW` gate

Any test case whose **own runtime exceeds ~500ms** must sit behind the slow-test gate, so the default suites stay fast enough to run on every save. Gating is about wall-clock cost, never importance — critical-path coverage may live behind the gate, because automation always opens it (below).

The mechanism, declared at the top of the file with the other helpers (`slowTestsEnabled` lives in `Testing/Internal/SlowTestGate`):

```ts
import { test } from "bun:test";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

const slowTest = test.skipIf(slowTestsEnabled() === false);

slowTest("escalates to SIGKILL when the SIGTERM wait expires", async () => {
    // ...
});
```

Rules:

- **Gate per case, not per file.** The threshold applies to an individual case's runtime. Gate only the cases that genuinely wait on wall-clock — real process spawns, signal waits, timeout expiries, production-parameter hashing — and leave the file's fast cases in the default suite.
- **Do not gate pre-emptively.** A case under the threshold stays ungated; the gate is a measured response to real runtime, not a precaution.
- **The gate opens with `VOLTIS_TEST_SLOW=true`**, normally via the `:slow` package scripts: `test:all:slow`, `test:feature:all:slow`, and module-specific variants where they exist (e.g. `test:hashing:slow`).
- **Every gated case must remain reachable by an automated run.** CI (`/run-ci`) always runs the `:slow` variants of both tiers, precisely so a slow-gated case is never coverage that no automated run executes — a gate nothing opens is deleted coverage wearing a green badge. If new work introduces gated cases outside those scripts' reach, wiring a runner for them is part of the same change.
- **Prefer a fast sibling when a seam makes one cheap.** When the behaviour a slow case pins can also be pinned quickly through an existing seam (an injectable timeout, a fake process), keep a fast sibling in the default suite; where only real wall-clock can prove it, the slow-gated case standing alone is acceptable because CI runs it.
- **Give long waits an explicit bun timeout** when a case's wall-clock can approach the runner's default per-test timeout.

## Live database tests — the `tests/Live/` tier

The Database module has a third module-local test category beside `Unit/` and `Integration/`: **`src/modules/Database/tests/Live/`**, for cases that talk to a real PostgreSQL server. The Queue module has one too, **`src/modules/Queue/tests/Live/`**, for its driver, workers, supervisor and scheduler against the same server, and so does the Session module, **`src/modules/Session/tests/Live/`**, for its database driver, its saves and lock under real concurrency, its table install, and an app's session over a real socket, and the Mail module, **`src/modules/Mail/tests/Live/`**, for its SMTP driver against a mail server the tests start on `127.0.0.1` (`LocalSmtpServer`, with a throwaway certificate from `TestCertificate`, both in `Testing/Internal/Mail/`), and for queued mail sent by real workers, the mail history and its table, and the minified build, against the same server, and the Auth module, **`src/modules/Auth/tests/Live/`**, for signing in and out, links, codes and auth mail, the users table's install, streams and a signed-in app over a real socket, booted through `AuthLiveApp` (`Testing/Internal/Auth/`), each under the same gate and the same rules. No live case reaches a mail server outside the machine. It is a different axis from the slow gate — slow means "costs wall-clock", live means "needs infrastructure" — and the two are never conflated:

- **The live tier runs by its own commands, never inside `test:all` and never in CI.** `bun run test:database:live` opens the gate (`VOLTIS_TEST_DATABASE_LIVE=true`) and targets the Database module's `Live/` directory, `bun run test:queue:live` the Queue module's, `bun run test:session:live` the Session module's, `bun run test:mail:live` the Mail module's, and `bun run test:auth:live` the Auth module's, each running four files at once; each has a `:keep` variant that additionally sets `VOLTIS_TEST_DATABASE_KEEP=true`. `bun run test:live` runs every module's live tier in one run, six files at once. CI runs none of them — the PR template carries a manual checklist line for each before merge, and wiring a CI Postgres service is tracked as VOLT-447.
- **Live files must be inert under a closed gate** — `test:all` sweeps the whole module tree, so every live file uses BOTH layers (Bun runs a file's hooks even when every case in it is skip-marked):

  ```ts
  const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
  const harness = new LiveDatabaseHarness({ fileTag: "pool" });   // unique per file: its schema is voltis_live_pool

  beforeAll(async () => {
      if (liveDatabaseTestsEnabled() === false) { return; }
      await harness.start();
  });

  afterAll(async () => {
      await harness.stop();   // guaranteed no-op when never started
  });
  ```

- **The suite OWNS the `voltis_test` database** (the dev container's second database; `voltis_dev` is the developer's inspection playground and tests never touch it), and **each live test file keeps to a schema of its own**, `voltis_live_<tag>`, named by the unique tag its `LiveDatabaseHarness` (`Testing/Internal/Database/`) is built with:
  - **Every connection the harness hands out or describes** — the admin connection, `openConnection()`, `connectionTarget()`, `connectionConfigEntry()`, and through it `withLiveManager` and the composed apps' configs — sets `search_path` to the test file's schema, then `public`, so unqualified DDL lands in the test file's schema. A query that names a schema uses `harness.schemaName`, an extra schema the test file creates is named by `harness.extraSchemaName(...)`, and an extension is created `schema public`, where every test file's search path reaches it and no test file's drop removes it.
  - **`start()` clears the test file's own schemas** (a kept or crashed earlier run's) and creates its schema afresh; **`stop()` drops them** unless the keep flag is set, so a kept run keeps every test file's schema for inspection and can never fail a later run. Neither terminates a session or drops anything outside the test file's prefix, so no test file can end another's sessions or drop its objects, which is what lets the tier run its test files in parallel. `voltis_test` itself is never dropped.
  - **One run of a test file at a time.** `start()` takes a session-level advisory lock keyed by the test file's schema on its admin connection, and refuses to start, naming the session holding it, while another run of the same test file is running: two runs of one test file share its schema, so each would drop the other's tables mid-run, and a table installed while the schema was gone lands in `public`. `stop()`, or a crash, closes the admin connection, which releases it.
  - **A drop waits at most the harness's lock timeout** for any one lock on an object in the test file's schemas (long enough for a terminated client's backend to leave), then fails naming the sessions still holding them, so a case that leaked an open transaction is named, never waited on. A name Postgres would truncate — an `application_name` or a schema name over 63 bytes — is refused.
  - **A test file is self-sufficient.** It bootstraps whatever process-wide state it reads (a test logger, say) itself, since a run in parallel, or of the test file alone, gives it no earlier test file to lean on. A hook or test that outlives Bun's timeout is abandoned by the runner while its async code runs on into the next test file, which is why no harness call reaches beyond its own test file's schemas.
  - Suite tables still use the `voltis_live_*` naming convention, so a leftover is self-describing.
  - **A tag is unique across every module's live tier**, not only within one: every live tier shares `voltis_test`, and a schema is named by its tag alone. `LiveDatabaseHarness.test.ts` scans every `tests/Live/` directory for it.
- **All live traffic goes through the module's own `PostgresDriver`** via the harness (`adminExecute`, `openConnection`, `connectionConfigEntry`, `terminateBackend`, …) — one source of coordinates, and `pg` stays contained to its one adapter.
- **Live cases that need a whole application boot the composed `live-app` fixture through `LiveApp`** (`Testing/Internal/Database/`): it composes `Database/tests/fixtures/live-app` with each scenario's `config/database.ts` generated from the configuration the case builds out of `harness.connectionConfigEntry(...)`, so the voltis_test coordinates never fork away from the harness's own, boots it in-process, and, through `LiveApp.installTeardown()`, settles every booted app's shutdown after each case, never swallowing a failed one. Cases that spawn the fixture as a real OS process use the shared spawn primitive, `SubprocessApp` (`Testing/Internal/Process/`), never a helper class written inside the test file — see *Reuse before building* above. The Queue module's live cases compose `Queue/tests/fixtures/queue-live-app` through `QueueLiveApp` (`Testing/Internal/Queue/`), which builds on `LiveApp.composeFrom()`, and spawn its workers through `SubprocessApp`. The Mail module's compose that fixture with the overrides in `Mail/tests/fixtures/mail-live-app/` through `MailLiveApp` (`Testing/Internal/Mail/`), and start its workers through `QueueLiveApp`. The two `SpawnedLiveApp` copies the Database live tier carries today are the duplication that rule now forbids, and they are consolidated into `Testing/Internal/` by a tracked follow-up.
- **A live case reads the queue's tables through `QueueLiveApp`.** Every worker serves the framework's own queue, and a worker running as an hour begins queues the framework's hourly prunes there, so a case reads the application's rows with `applicationRowsOf()`, `applicationRowCount()` or `applicationRowsFrom()`, and names the whole table with `wholeTableOf()` only to change or lock rows, add a trigger, or read the framework's own jobs on purpose. `Testing/tests/Unit/QueueTableReadsInLiveTests.test.ts` fails a live file that names `jobs`, `failed_jobs` or `finished_jobs` itself. `--max-jobs` counts no job on the framework's queue, so a worker started to take one job takes the case's job. Only a case about the framework's own jobs waits out the turn of the hour (`QueueLiveApp.waitUntilClearOfTheHourTurn()`).
- **No slow-gating inside the live tier** — live cases are inherently socket-bound and only run by explicit invocation; `VOLTIS_TEST_SLOW` never applies there.

## The example app's build smoke — frozen until VOLT-939

`apps/example-app/scripts/e2e-build-smoke-test.ts`, run by `bun run test:e2e:build`, builds the real example app with `voltis build --minify` and boots it as a deploy does. It began as a short check that the app survives minification and grew into a long script of detailed checks of framework behaviour. VOLT-939 (post-MVP) cuts it back to a thin check of the real app and moves those checks into each module's own tests. Until then the script is frozen:

- **Keep it passing.** When a change breaks a step, fix the change, or fix that step so it checks what it checked before, and change nothing else in the script.
- **Add no step and no check to it, and do not restructure or rewrite it.** Behaviour that needs checking in a minified build is checked in the owning module's live tier: compose the module's fixture, build it with `LiveApp.buildMinified()` (`Testing/Internal/Database/LiveApp.ts`), and run the bundle through `SubprocessApp` with `entry: LiveApp.BUNDLE_ENTRY`, as `Mail/tests/Live/MailMinifiedBuildLive.test.ts` and `Session/tests/Live/SessionViewsLive.test.ts` do. A feature test is the home when no database is involved.
- **It stays database-free.** No step may need a database: the script passes with none reachable, and a check that needs one belongs in the owning module's live tier. A page that saves a session needs the database, so the script opens none.
- **It is still run** for a change to the example app (its config, modules, routes or boot output), beside `bun voltis build --minify` for anything reflection-adjacent.

## Happy paths, error paths, and edge cases

Tests should cover successful behaviour, failure scenarios, and edge cases.

Do not only test happy paths.

Where applicable, include tests for:
- valid, expected input (happy paths)
- invalid input
- missing data
- malformed data
- constraint violations
- unsupported cases
- edge cases (boundary values, unusual but valid inputs, extreme conditions)

Error and edge case tests should verify:
- correct error handling
- expected failure behaviour
- stability of the system under invalid or unexpected conditions
- consistent behaviour at boundaries and limits

A feature is not fully tested unless its success cases, failure cases, and edge cases are all covered.

### Adversarial testing — try to break the implementation

Whenever the user asks for a test suite — and always when they ask for a **full test suite** while following these internal testing rules — **adversarial testing is a required part of the job, not an optional extra**: treat the implementation as something to break, not just to confirm. After the happy-path cases, deliberately construct inputs designed to exercise the **type-domain hazards** of the values the code handles. "Coverage of one value of type `T`" is not "coverage of `T`'s full domain", and most quietly-shipped bugs hide in the gap between the two.

If one of these adversarial cases fails, the first hypothesis is "the implementation has a bug to fix" — but **don't reflexively patch the code**. Stop and assess whether the right fix is genuinely clear. If there's any judgement involved — multiple valid approaches, a behavioural trade-off, a change that would affect documented semantics, an interaction with another rule, or a question about what the user actually intended — surface the failure to the user with the options and ask which way to go before implementing. Only when the fix is unambiguous should the assistant proceed directly: adjust the code, confirm the test passes, and leave the case in the suite as a regression guard. See [Test failure diagnosis](#test-failure-diagnosis-very-important) — do not weaken the assertion to make the failure go away.

Hazards worth a probe per primitive type (extend for the actual value the code handles):

- **`number`**: IEEE 754 rounding (`0.1 + 0.2 !== 0.3`, `0.3 % 0.1 !== 0`), `NaN`, `±Infinity`, `-0`, negative values where the implementation looks signed-agnostic, very large / very small magnitudes.
- **`string`**: emoji and surrogate pairs (`"🙂".length === 2`), combining marks (`"é"` vs precomposed `"é"`), normalisation form differences, empty string, very long input. Write any non-printable code point (NUL, DEL, separators, lone surrogates) as an escape, never a raw byte — see *Keep test files plain-text* below.
- **`Date`**: DST transitions, leap years, timezone offsets, year boundaries, `new Date("invalid")`.
- **arrays / records**: empty, single-element, sparse / holes, duplicates, prototype-polluted keys (`__proto__`, `constructor`).
- **regex / parsers**: pathological inputs that could trigger catastrophic backtracking; inputs containing the delimiter or escape characters of the parser's own grammar.

The list isn't exhaustive — it's a starting set. The mindset is the thing: pick the type the implementation operates on, list its known footguns, and write a case for each. If the implementation can't handle one, that's the bug the test suite was supposed to find.

### Keep test files plain-text — no accidental git-binary blobs

The adversarial string cases above (NUL, DEL, BOM, line / paragraph separators, zero-width and bidirectional characters, lone surrogates) must be written as **escape sequences in source**, never as a raw non-printable or invisible character pasted into a string literal:

```ts
// ✅ GOOD — plain-text source, byte-identical at runtime
const nameWithNul = "a\x00b";   // U+0000 NUL
const nameWithDel = "a\x7Fb";   // U+007F DEL

// ❌ BAD — a raw NUL / DEL byte in the literal turns the whole file binary
```

`Testing/tests/Unit/ControlByteContainment.test.ts` enforces it across `src/modules/` and `tests/Feature/`: every raw C0 and C1 control but tab, newline and carriage return, every format character (zero-width characters, bidirectional controls, the soft hyphen, the BOM), and the line and paragraph separators. A file a tool writes can hold one even when the escape was meant, so the scan is the guard, not a review habit.

A single raw control byte makes git classify the **entire file as binary**: `git diff` shows no hunks, GitHub renders "Binary file not shown", `blame` and normalisation tooling break, and the PR review bot cannot anchor inline comments to it. The escape form (`\x00`, `\x7F`, `\uHHHH`) is byte-for-byte identical at runtime — `charCodeAt(1)).toBe(0)` behaves exactly the same — so always pair it with length / `charCodeAt` assertions that pin the intended byte against silent drift.

This bans only the *accident*, not the technique. Testing control characters is encouraged — it is exactly the kind of type-domain hazard the section above asks for — and a genuinely-needed binary asset committed under `tests/fixtures/` is still fine. The rule is simply that a standard `*.test.ts` file should never silently become a git-binary blob when a plain-text escape would do.

### Pin the failure path — `.ok === false` is not enough

When a test asserts that a specific validator, branch, or rejection path fires, **the assertion must pin *which* path fired** — not just that *some* path did. The anti-pattern this guards against is **"passes the test by accident"**: the test fixture trips an *earlier* validator than the one the test is supposed to exercise, `.ok === false` is true for the wrong reason, the targeted branch is entirely uncovered, and a regression that deletes that branch ships green.

This is a special case of [Test names and comments must be durable](#test-names-and-comments-must-be-durable) and [Test failure diagnosis](#test-failure-diagnosis-very-important): a green test that's green for the wrong reason gives the same false confidence as a comment that's drifted from the code.

**The pattern is most common in sequential validators** — parsers, schema validators, multi-stage guards. A function like:

```ts
if (!regex.test(input))         { return Result.error(/* shape */); }
if (parsedCost < 4)             { return Result.error(/* bounds */); }
if (decoded.length === 0)       { return Result.error(/* empty */); }
```

…has three legitimate rejection paths. `.ok === false` is true for any of the three, so an assertion that goes no deeper can't tell them apart. If your fixture accidentally trips the regex when you meant to test the bounds check, the test passes silently and you've covered nothing.

**Bad — covers nothing on regression:**

```ts
test("rejects costs outside [4, 31]", () => {
    const result = parser.parse("$2b$03$<54-char-data>");
    expect(result.ok).toBe(false);     // ← true, but for the WRONG reason
});                                    //   (regex failed; bounds never ran)
```

**Good — pins the targeted validator:**

```ts
test("rejects costs outside [4, 31] — and the rejection comes from the bounds check, not the length regex", () => {
    const result = parser.parse("$2b$03$<53-char-data>");
    expect(result.ok).toBe(false);
    if (result.ok === true) throw new Error("unreachable");
    expect(result.error.message).toContain("legal [4, 31] range");
    expect(result.error.message).toContain("3"); // names the offending value
});
```

**The prescriptive rule.** When writing a "rejects bad input" test:

1. **Assert on a path-unique signal**, not just `.ok === false`. The cheapest such signal is the error message (`expect(error.message).toContain("<phrase only this validator emits>")`). For typed error hierarchies, `instanceof <SpecificError>` is even stronger.
2. **The test name should name the path being exercised** ("…and the rejection comes from the bounds check, not the length regex"). The describe-block reader should know without opening the file which branch this case pins.
3. **Sanity-check the fixture by running the parser/validator on it once and reading the actual error message** before committing the test. If the message you get back isn't the one your test asserts on, your fixture is hitting the wrong path — fix the fixture, don't relax the assertion.
4. **Mentally simulate "what happens if the targeted branch is deleted?"** If the test would still pass, it isn't testing that branch — rewrite it until removing the branch breaks the test.

**Why this matters beyond parsers.** The same anti-pattern appears anywhere a function has multiple early-return failure paths: middleware that runs through a chain of guards, schema validators with field-level and shape-level checks, permission systems with role + scope + ownership gates. Wherever "this should fail" has more than one *way* to fail, the test has to say which.

## Default behaviour

During development:

- Do not automatically create new test files
- Do not aggressively modify tests during rapid iteration
- Do not interrupt development flow with unnecessary test generation

### Allowed behaviour

- update existing tests when relevant code changes
- fix broken tests during development
- keep tests in sync with implementation changes
- remove tests that are no longer valid or meaningful

### Test creation control

New tests should only be created when:

- explicitly requested by the user
- the user indicates a feature/module is ready for testing
- Feel free to suggest that a module or feature may need additional testing

### Development priority

Framework development comes first.

Testing should support development, not interrupt it.

Avoid over-focusing on testing during early or rapidly changing implementation phases.

## Timing

Testing should generally occur:

- after a feature or module reaches a stable state
- before considering the feature complete

Do not attempt to fully test unstable or incomplete designs.

## Design philosophy

Voltis internal testing should be:

- simple
- structured
- module-based
- easy to navigate
- low overhead
- aligned with framework architecture

Avoid:

- global test sprawl
- overly complex test systems
- premature abstraction
- mixing framework testing with userland concerns

## Usage of describe() and test() and best practices

You should focus on good test organisation with `describe()` to group tests. You should describe very clearly what is being tested and give a good description in `test()`. Test descriptions should read like English and not be vague.

Feel free to add examples in code comments for complex tests or where you think it would aid what is being tested. For example, showing a route which is being tested.

Keep tests readable and structured, not minimal or cryptic. Tests should read like documentation of how the component behaves.

Make sure to make the most of Buns test runner features when writing tests. On Buns test runner docs, follow the best practices there.

### Test names and comments must be durable

Test descriptions, `describe()` titles, and inline comments live in the codebase forever. They are read by future maintainers who have no access to the conversation, PR thread, review comments, or chat that produced the test. Anything that only makes sense with that ephemeral context is dead weight at best and confusing noise at worst.

**Never write test names or comments that reference:**

- Code review comments or reviewers (e.g. "the reviewer's headline case", "the case the reviewer flagged", "fix recommended by the reviewer", "the bug X called out in review").
- AI conversations, chat sessions, or prompts that produced the test.
- The PR or commit that introduced the test (e.g. "added in PR #123", "the headline case of this change").
- The current task or work in progress framing (e.g. "the headline regression", "the headline case", "the case from this fix") — these phrasings hint at chat context even when no reviewer is named.

**Durable framings that ARE fine** (because they describe the codebase, not the conversation):

- "Regression: ..." prefacing a comment that explains the underlying bug class. The word *regression* refers to a property of the codebase that persists across time.
- Naming the bug, mechanism, or specification clause being pinned: "the silent-bypass canary", "the sort-comparator canary", "ISO 8601 §4.4.3.3 mandates ...".
- Describing the test's role in the codebase: "the boundary case where W combines with other components", "the both-options-combined case", "out-of-range hour silently dropped under old regex".
- Linking to a durable artefact by content, not by review reference: "Before the fix, X was parsed to Y, then silently dropped to Z" — the *what* and *why* survive; the *who flagged it* does not.

**Rule of thumb:** read the test name aloud as if you encountered it in two years with no prior context. If the name only makes sense because you remember the conversation that produced it, rewrite it. A test that reads like documentation of the component's behaviour is the goal; a test that reads like a footnote to a chat is the failure mode.

### Test failure diagnosis (Very important)

When a test fails, do not assume the test is wrong.

A failing test may indicate:
- the test is incorrect
- the implementation is incorrect
- the expected behaviour is unclear
- the feature design has changed and both code and test need review

Do not blindly modify a test just to make it pass.

Before changing a failing test, consider:
- whether the implementation contains a real bug
- whether the test still reflects the intended behaviour
- whether the expected result is actually correct
- whether the failure reveals a mismatch between design and implementation

Prefer diagnosing the cause of the failure before making changes.

Do not weaken assertions, remove coverage, or rewrite tests purely to force a passing result.

If diagnosing the failure reveals that the right fix involves judgement — a behavioural trade-off, multiple valid approaches, a change to documented semantics, or a question about intent — surface the options to the user and ask which way to go before implementing. Reflexively patching code without that check is how subtle regressions and unwanted behaviour changes ship.

A passing test suite is only valuable if the tests still verify the correct behaviour.

## Building a test suite with a Claude workflow (ultracode)

When a suite is built by fanning work out to multiple agents (e.g. an ultra code work flow), the orchestrator must produce ONE coherent suite, not N overlapping ones. Every agent still follows all the rules above; in addition:

- **One owner per area — no duplicated coverage.** Give each agent a distinct component/file with explicit exclusions at shared boundaries ("X is owned by another agent — do not test it"). Comprehensive means each area is covered *once*; the same case tested two or three times across agents is waste, not thoroughness.
- **No coverage gaps.** A missing area is as bad as a duplicated one — between them the agents must cover the whole change (happy paths, error paths, and edge cases for every new component), at the right tier.
- **Correct tiers.** Choose unit / integration / feature per the definitions here and in the feature-testing rules; feature tests stay opt-in-by-necessity (assembled-surface only), never a re-run of unit/integration matrices over the wire.
- **Quality holds per agent.** *Pin the failure path*, *try to break it*, durable names, and plain-text escapes apply to each agent's file individually — fanning out is no excuse for shallow assertions.
- **Helpers at the top.** Declare test helpers above the test cases, never at the bottom of the file (hoisting works but reads poorly).
- **Slow-gate wall-clock cases.** Any case over the ~500ms threshold uses the `VOLTIS_TEST_SLOW` gate per the slow-tests section above — agents must not leave real wall-clock waits ungated in the default suite, and must not invent alternative gating mechanisms.
- **Agents add or adjust the helpers they need, when the change is reasonable.** A missing option or method, a small helper two of an agent's files need, or a fix to a helper that is wrong: the agent makes it, as *Reuse before building* describes, with a case in the helper's own test, and reports what it changed. It never copies a helper into a test file instead. Two agents never change one helper file at once: the orchestrator says which agent owns each shared file it expects to change, and another agent that needs a change there reports it for the owner or the orchestrator to make. A substantial change, such as new infrastructure, a rework of a helper many suites use, or a change to what a fake answers that other suites rely on, is put to the user with what it would take, and is not made without their go-ahead. Before the suite is reported done, the orchestrator shares any helper the agents report as repeated across their files.
- **Agents never touch git.** No `git add`, `git commit`, or staging of any kind — the developer owns all git writes. Agents only write and run their own test files.
- **Surface every bug found.** An agent that uncovers an implementation bug while writing tests may fix it ONLY when the fix is unambiguous (and still reports it); anything needing a judgement call — a behavioural trade-off, more than one valid fix, or a change to documented semantics — is left untouched, not patched on a guess. Either way the finding goes in the agent's return so the orchestrator can relay every bug (fixed or open) back to the developer to decide on. A green suite must never quietly hide a bug an agent worked around.
- **Verify the suite as a whole.** Per-file self-checks miss cross-file / global-state interactions: after the fan-out, run the full suite together, confirm no implementation files were modified beyond any explicitly-reported obvious fixes, and audit the points above before reporting done.

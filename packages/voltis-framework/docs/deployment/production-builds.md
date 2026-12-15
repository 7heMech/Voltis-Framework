# Production Builds

Voltis ships two CLI commands — `voltis compile` and `voltis build` — that prepare a userland app for production deployment. This page explains what each command does, how the production runtime differs from development, and what artefacts you need on your server.

A bundle is the recommended way to run an app in production. When a build does not suit a deploy, a production server can also run the app from its source by hand, with `bun main.ts`, building only the front end ([Running your app — Running the source instead](../getting-started/running-your-app.md#running-the-source-instead)).

---

## Two ways to run: from source and from a bundle

### From source (`bun voltis dev`, `bun main.ts`)

Run from its source, in development through [`voltis dev`](../console/dev.md), which starts `main.ts serve` and starts it again on each change, or with `bun main.ts` directly, in development or in production, Voltis boots in **dynamic mode**:

- The framework scans `modules/` and `shared/` with `Bun.Glob` to discover your module files.
- It reads each module's source file with a dynamic `import(absolutePath)` call.
- The service container resolves class metadata via `Function.prototype.name` lookups in an index built from the AST scan.

This keeps the dev workflow completely zero-config — you add a file, and `dev` restarts the server with it.

### From a bundle (`dist/main.compiled.js`)

In a bundle, dynamic file scanning and `Function.prototype.name` lookups are unsafe:

- Bundlers inline all source into one file. The original paths no longer exist.
- Minifiers mangle class names, so `.name` lookups silently return wrong or empty strings.

`voltis build` compiles all necessary metadata into the bundle so the framework never has to guess:

- Module discovery reads a **static manifest** instead of scanning the filesystem.
- The service container resolves constructors via **identity lookups** against a compiled class registry.
- Parameter metadata is **embedded as JSON** inside the bundle.

---

## `voltis compile`

`voltis compile` performs an AST scan of your application's source tree and writes two artefacts to `storage/framework/cache/`:

| Artefact | What it is |
|---|---|
| `dependency-map.json` | Metadata for every discovered class: constructor parameters, method parameters, export kind. |
| `class-registry.generated.ts` | Static TypeScript that imports every class and exposes two maps: `byClassKey` (key → constructor) and `byConstructor` (constructor → key), plus a `moduleEntries` list for module discovery. |

Run it from your application root:

```bash
bun voltis compile
```

Or using the binary:

```bash
bunx voltis compile
```

You do not need to run `voltis compile` separately before `voltis build`. The build command always runs compile internally as its first step. `voltis compile` is exposed on its own for CI checks, pre-commit hooks, or tooling that needs the artefacts without producing a bundle.

### When to run `voltis compile` standalone

- CI pipeline that validates the compiled artefacts are up-to-date with source.
- IDE integration that needs the class registry for static analysis.
- Pre-commit hook to prevent stale artefacts from reaching the repo.

---

## `voltis build`

`voltis build` bundles the app's code and the framework's into one file, `dist/main.compiled.js`. The server still needs some of the app's files beside that file ([What the server needs beside the bundle](#what-the-server-needs-beside-the-bundle)). It:

1. Builds the front end, when the application has one. An application whose root holds a Vite config file (`vite.config.ts`) has `vite build` run first, which writes `public/build/`. If it fails, the command stops there and nothing of the backend is built. An application with no Vite config file skips this step.
2. Runs `voltis compile` (always — this refreshes both artefacts).
3. Compiles the **command manifest** (`storage/framework/cache/command-manifest.json`) — the metadata that lets console commands dispatch from the bundle without scanning source. See [Console commands and the production bundle](#console-commands-and-the-production-bundle).
4. Writes a thin wrapper entry at `storage/framework/cache/main.compiled.ts`. This wrapper installs the compiled artefacts before delegating to your real `main.ts`.
5. Spawns `bun build` against the wrapper, producing `dist/main.compiled.js` (or another path if you customise `--outdir`).

Run from your application root:

```bash
bun voltis build
```

### Build flags

| Flag | Description |
|---|---|
| `--minify` | Enable minification. Recommended for production — this is the flag that validates minification-safety. The front end follows it too: Vite minifies its build with the flag, and leaves it unminified without. |
| `--outdir <dir>` | Output directory. Defaults to `dist/`. |
| `--compile` | Produce a single executable, `dist/app`, via `bun build --compile`, in place of the bundle. **Experimental** — see below. |

### Recommended production build

```bash
bun voltis build --minify
```

This produces `dist/main.compiled.js`. Run it on your server:

```bash
bun dist/main.compiled.js
```

---

## What the build produces

After `voltis build --minify`:

```tree
dist/
  main.compiled.js      ← the deployable bundle (3–10 MB depending on app size)

public/build/           ← the front-end build, when the app has a Vite config file

storage/framework/cache/
  dependency-map.json           ← metadata cache (used by dev-time boots)
  class-registry.generated.ts   ← static class registry (bundled into dist/)
  command-manifest.json         ← console command manifest (bundled into dist/)
  main.compiled.ts              ← auto-generated wrapper entry (do not edit)
```

`dist/` is what the build makes for the server. The `storage/` artefacts are intermediate build outputs used during the compile step; they stay on the build machine, not the server.

### What the server needs beside the bundle

The bundle holds the app's code and the framework's. It does not hold the app's config: the config files are TypeScript the bundle loads from disk as it starts, so what those files import must be on the server too.

| On the server | Why |
|---|---|
| `dist/main.compiled.js` | The app's code and the framework's, bundled. |
| `config/` and `env.schema.ts` | Loaded from disk as the app starts ([Config and env in production](./config-and-env-in-production.md)). |
| The environment | The variables `env.schema.ts` declares, set by the process manager or in a `.env` file in the folder the app is started from. |
| `node_modules/` | The config files and `env.schema.ts` import the framework (`voltis/config`), and that import is resolved from disk, not from the bundle. Install it on the server with `bun install --production`, which reads `package.json`. The console's decoration libraries are there too ([Console commands and the production bundle](#console-commands-and-the-production-bundle)). |
| `tsconfig.json` | It maps the app's `@` aliases, which a config file may import through. |
| Every app file a config file imports | The starter kit's `config/auth.ts` imports its page paths from `modules/Users/`, so that file must be there. Shipping `modules/` and `shared/` whole is the simple way to be sure. |
| `public/` | The files the server serves, the front end's build among them (below). |
| `database/migrations/` | The app's migrations, which `db:migrate` reads when it runs on the server. |
| `storage/` | Writable: logs and the running server's files. The app creates it when it is missing. |

The bundle never reads `main.ts`, `bootstrap/`, `vite.config.ts` or the two type-check tsconfig files.

Never run a bundle in a folder with no `node_modules/` at all. Bun then tries to fetch what the config files import as the app starts, and where it cannot (`bun --no-install`, a machine with no network) the app does not start.

An app that serves files from its `public/` folder deploys that folder too. The bundle does not contain it: the server reads `public/` from disk, at the `applicationBasePath` the build embedded, as it starts. The front-end build is inside it, at `public/build/`, with the manifest the server reads to name the built files in a page. The two come from one build, so deploy them together: a server started against a manifest it cannot read stops as it starts.

A file the app reads from disk when it sends mail is deployed too: an attachment named by its path, and an image a mail view embeds. The bundle does not contain them. Each is read when the mail is sent, so it must be on every host that sends: the web server for a mail sent with `send()`, and each queue worker for a queued one. A relative path is read from the application's root folder, and a file outside that folder is read only when the call that names it allows it. A path that leads through a symbolic link is refused, though the root folder itself may be reached through one, as a current-release link is. See [Mail — Attachments and images](../mail/attachments-and-images.md).

> **`dist/` and `public/build/` are gitignored by default.** The `create-voltis` template and `apps/example-app` both ignore them, so neither build enters source control.

---

## Deploys and files that are gone

A deploy replaces the front end's built files, while browsers may still hold pages that name the old ones. What each part of the front end does across a deploy:

- **The shell is never cached.** The HTML page the Vue application starts in is sent `private, no-cache`, so every load asks the server for it, and a load after a deploy gets the shell that names the new files. A CDN in front of the app must not be set to cache it.
- **The built files under `public/build/` are cached for a year** (`public, max-age=31536000, immutable`), and their names change whenever their content does. A load or a reload after a deploy names new files, so nothing has to be done to make a browser fetch them ([Static files](../core-concepts/http/static-files.md#the-headers-a-file-is-sent-with)).
- **A tab opened before the deploy still names the old files.** The build removes them, and the starter kit loads each page's code the first time someone goes to that page, so the first visit to a page that tab has not opened yet would find its file gone. The kit loads that page afresh from the server instead, at most once in ten seconds; a file still missing after that shows the banner that asks the person to reload ([Building with Vue — Errors no code caught](../frontend/building-with-vue.md#errors-no-code-caught)).
- **Ship the build and the server together, and restart the server,** which reads the build's manifest as it starts.
- **An old tab runs the old front end until it reloads,** and its calls reach the new server. A route or a JSON shape the old pages use keeps working for one deploy, or those pages show their failure message.

---

## Console commands and the production bundle

The production bundle is **argv-aware**: `bun dist/main.compiled.js <command>` dispatches any console command (`key:rotate`, `list`, your own commands), and no arguments means `serve`. The console runtime therefore ships inside the bundle — but the third-party libraries behind its **interactive decoration** (the banner, spinners, progress bars, task lists, and interactive prompts) deliberately do not.

Queue workers run from the bundle as well: `bun dist/main.compiled.js queue:work`, or `queue:start --dist` for workers under the supervisor. Each worker's lease thread starts from the same bundle, which runs your `main.ts`, so `runFromCommandLine()` hands the thread over there as it does in development ([Running in production](../queue/production.md)).

One built-in command does not run from a bundle: `schema:validate` reads the app's schema files from source, so it runs in development and CI; from a deployed bundle, whose app root carries no source tree, it refuses and says so ([Validating schemas](../database/schema/validating-schemas.md)).

`voltis build` automatically marks those decoration libraries as external, so their code is never inlined into `dist/main.compiled.js`. Three reasons:

- **Some of them do not survive bundling.** They read asset files from their own package directory on disk at runtime — a bundled copy would look for files that no longer exist next to the bundle.
- **Third-party code and `--minify`.** They are not written to Voltis's minification-safety rules, so keeping them out of the minified bundle removes that entire risk surface.
- **Production commands are non-interactive.** Deploy scripts, CI, and cron are where bundled commands run — and there the decoration never renders anyway.

Text styling and colour are **not** part of the decoration tier. Styling is a core framework concern used by the always-on runtime (server log output is coloured through the same layer), so it bundles normally. Styled output works in every tier below — only the decorative layers depend on external packages.

### What happens at runtime

Each decoration library is imported lazily, inside the IO method that uses it, and an import failure routes to the same plain-output paths used for non-TTY output:

| On the server | Console decoration |
|---|---|
| The decoration libraries are installed (they are ordinary dependencies of `voltis`, so `bun install` brings them) | Full: banner, spinners, progress bars, task lists, interactive prompts. |
| A decoration library cannot be loaded | Plain: banner skipped, spinners and task lists become simple lines, prompts follow non-interactive semantics. |

Commands are **fully functional in both tiers** — same behaviour, same output content, same exit codes. In the plain tier, prompts behave exactly as under `--no-interaction`: a prompt with a declared default uses it; a prompt with no default fails loudly asking for an explicit flag such as `--force`.

Decoration is opportunistic; function is guaranteed: a command never fails because a decoration library is missing. `node_modules/` is still part of every deploy, since the app's config files import the framework from it ([What the server needs beside the bundle](#what-the-server-needs-beside-the-bundle)).

---

## The wrapper entry (`main.compiled.ts`)

`voltis build` writes a small auto-generated file:

```typescript
// AUTO-GENERATED by `voltis build`.
// Re-run `voltis build` to regenerate it.

import dependencyMapPayload from "./dependency-map.json";
import commandManifestPayload from "./command-manifest.json";
import { compiledClassRegistry } from "./class-registry.generated";
import { setCompiledArtefacts } from "voltis/system";

setCompiledArtefacts({
    classRegistry: compiledClassRegistry,
    dependencyMapPayload: dependencyMapPayload as any,
    commandManifestPayload: commandManifestPayload as any,
    applicationBasePath: "/absolute/path/to/your/app",
});

await import("../../../main");
```

Key points:

- **Do not edit this file.** It is regenerated every time you run `voltis build`.
- The `applicationBasePath` is the **absolute path of your project root at build time**, embedded as a string literal. The running bundle uses this path to find `config/*.ts` and `env.schema.ts` at runtime — see [Config and env in production](./config-and-env-in-production.md).
- Your `main.ts` is imported as-is after the artefacts are installed. The `main.ts` file itself never changes.

---

## The compiled class registry

`class-registry.generated.ts` contains a static map of every class in your application that the container needs to resolve. Example:

```typescript
import { CalendarModule } from "../../../modules/Calendar/CalendarModule";
import { CalendarController } from "../../../modules/Calendar/Interface/Controllers/CalendarController";
import { GetEventsHandler } from "../../../modules/Calendar/Application/Queries/GetEvents/GetEventsHandler";
// ... all other classes

export const compiledClassRegistry = {
    byClassKey: new Map([
        ["modules/Calendar/CalendarModule.ts#CalendarModule", CalendarModule],
        ["modules/Calendar/Interface/Controllers/CalendarController.ts#CalendarControllerDefinition", CalendarController],
        // ...
    ]),
    byConstructor: new Map([
        [CalendarModule, "modules/Calendar/CalendarModule.ts#CalendarModule"],
        // ...
    ]),
    moduleEntries: [
        {
            sourceFilePath: "modules/Calendar/CalendarModule.ts",
            candidateModuleConstructors: [CalendarModule],
        },
        // ...
    ],
} as const;
```

The `byClassKey` map resolves constructor references without dynamic imports. The `byConstructor` map resolves class keys without relying on `Function.prototype.name` (which minifiers mangle). The `moduleEntries` list replaces the filesystem scan entirely.

### The export contract

For a class to appear in the compiled registry, it must have a **statically detectable export** — a path the bundler can follow through `import` statements. The supported forms are:

```typescript
export class MyService { ... }                  // simplest and recommended
export { MyService };                           // also works
export const MyAlias = MyService;               // value-alias (bindController pattern)
export default class MyService { ... }          // supported but not recommended style
```

A class with no export form is not reachable by the bundler and will be absent from the registry. If you miss one, `voltis build --minify` will catch it at the first request with a clear error naming the class and the fix.

> **Recommended:** always use `export class ControllerDefinition extends Controller`. This is the clearest form and is what the Voltis docs show throughout.

The ORM adds nothing to this contract. A repository is an ordinary exported class the container builds from its constructor like any other, through the compiled class registry in a bundle. The unit of work is not a container service: the framework registers no `typeName` for it, and userland registers nothing for it. A tier-2 repository's contract is bound in the module's service provider like any other contract. See [ORM — Table repositories](../database/orm/table-repositories.md) and [ORM — Aggregate repositories](../database/orm/aggregate-repositories.md).

Event listener and subscriber classes join this contract, since the container resolves them at runtime with no binding naming them. One whose file does not export it fails the boot with `UnplaceableRootClassError`, in development as in a build, rather than at its first dispatch. A publisher is only read, so nothing asks it to be registered. Diagnostics name a listener or an event from the class metadata the container scanned; where none applies, a `displayName` keeps the name readable ([Events — Names in production builds](../events/errors.md#names-in-production-builds)).

Job classes, queued listeners, the events a queued listener hears and scheduled job classes join it too. A worker finds each again from a key stored with the job, which a build maps to the class by identity. A class not exported from a scanned file is refused with `InvalidJobClassError`, naming why: a job class when it is queued, an event when it is dispatched to a queued listener, and a queued listener or a scheduled job class when the app boots, where that error is the cause of the boot's own refusal (`ListenerRegistrationError`, `ScheduleDefinitionError`). One difference between the two modes: development finds a class by its name, so two classes of the same name in different modules are refused there (`ambiguous`), while a build accepts them and runs each as itself. Give job classes names unique across modules ([Jobs](../queue/jobs.md)).

Log output reads a class's name too, for a class instance or a function a log call is given: a build shortens it, and a static `displayName` keeps it readable ([Formatters — Class names in a production build](../logging/formatters.md#class-names-in-a-production-build)). An error is written with its `name`, which needs nothing extra.

Mail classes join it too. The container builds a mail class, and a queue worker finds a queued mail's class again by a key stored with the mail. So a mail class must be exported from a file under `modules/` or `shared/`: one that is not is refused with `InvalidMailClassError` (`unexported`, `unscanned`) when `send()`, `queue()` or `preview()` names it. The same rule applies in development, so a class that sends there sends from a build ([Mail — Mail classes](../mail/mail-classes.md)).

---

## Dev vs prod comparison

| Aspect | From source (`bun main.ts`) | From a bundle (`dist/main.compiled.js`) |
|---|---|---|
| Module discovery | `Bun.Glob` scan of `modules/` and `shared/` | `moduleEntries` from compiled registry |
| Class loading | `await import(absolutePath)` | Registry `byClassKey` map |
| Constructor lookup | `classNameIndex.get(ctor.name)` | Registry `byConstructor` identity map |
| Parameter metadata | Compiled from AST at each boot | Embedded JSON payload in bundle |
| Config loading | Dynamic `import(absolutePath)` of `config/*.ts` | Dynamic `import(absolutePath)` of `config/*.ts` (same — not bundled) |
| `applicationBasePath` | `import.meta.dir` passed from `main.ts` | Embedded absolute path from build time |
| Minification-safe | N/A | Yes |

---

## `--compile` (experimental)

`voltis build --compile` passes `--compile` to `bun build`, producing a single executable in place of the bundle:

```bash
bun voltis build --compile
# produces: dist/app  (a native binary)
```

This uses Bun's single-file executable feature, and is experimental in Voltis's current release. The executable holds the Bun runtime with the app's code and the framework's, and is started by itself (`./dist/app`), with no `bun` before it.

It is **not self-contained**. Like the bundle, it loads `config/*.ts` and `env.schema.ts` from disk, at the `applicationBasePath` embedded at build time, so it needs everything [the bundle needs beside it](#what-the-server-needs-beside-the-bundle): `node_modules/`, `tsconfig.json`, the app files a config file imports, and `public/`. It is built to read `tsconfig.json` and the installed packages' `package.json` files when it runs, which is how those imports are found. Unlike `bun`, it fetches no missing package itself, so without `node_modules/` it does not start.

Verify the binary against your deployment target before relying on it in production.

---

## Recommended npm scripts

A new app's `package.json` has these:

```json
{
  "scripts": {
    "dev": "bun voltis dev",
    "build": "bun voltis build --minify",
    "start": "bun dist/main.compiled.js",
    "typecheck:server": "tsc --noEmit -p tsconfig.server.json",
    "typecheck:resources": "bun --bun vue-tsc --noEmit -p tsconfig.resources.json"
  }
}
```

- **`dev`** runs [`voltis dev`](../console/dev.md): the server, restarted on each change, and the Vite development server beside it. It is how to develop, with or without a front end.
- **`build`** builds the front end and the bundle, minified.
- **`start`** runs the bundle `build` made, so a production server runs what was built.
- **`typecheck:server`** checks the server's code, which neither Bun nor a build does.
- **`typecheck:resources`** checks the browser's code, which a build does not.

`start` runs the bundle in the **foreground** — the right shape under a process supervisor (systemd, Docker, Kubernetes). On a host where nothing supervises the process, `bun voltis server:start --dist` runs the same bundle **detached** with a managed lifecycle — pid/status files, `server:status` stats, graceful `server:stop`. See [Detached server management](../console/detached-server.md). To run the app from its source instead, with no build of the server, use `bun voltis serve` or `bun main.ts` ([Running the source instead](../getting-started/running-your-app.md#running-the-source-instead)).

---

## Related

- [Running your app](../getting-started/running-your-app.md) — which command to run in development and which in production.
- [Assets and Vite](../frontend/assets-and-vite.md) — the front end `voltis build` builds first, and the manifest the server reads.
- [Building with Vue](../frontend/building-with-vue.md#errors-no-code-caught) — what the starter kit does with a page whose code a deploy removed.
- [Static files](../core-concepts/http/static-files.md) — `public/`, which the bundle does not hold and the server reads from disk.
- [Detached server management](../console/detached-server.md) — running the built bundle as a managed background process via `server:start --dist`.
- [Config and env in production](./config-and-env-in-production.md) — where `config/*.ts` and `.env` files must live for a production deployment.
- [Controllers](../core-concepts/controllers.md) — export requirements for controller definition classes.
- [Service Container](../core-concepts/service-container.md) — how the container resolves services.
- [Events — Registering](../events/registering.md#what-the-boot-checks) — what the boot checks of a listener class.
- [Jobs](../queue/jobs.md) — the export a job class needs, class names across modules, and moving or renaming a job class.
- [Running in production](../queue/production.md) — workers from the compiled bundle, and deploying new code to running workers.
- [Mail — Going to production](../mail/going-to-production.md) — the files a host that sends mail needs, and what else to check before real mail goes out.
- [Modules](../core-concepts/modules.md) — how modules are discovered and booted.
- [Framework modules](../architecture/framework-modules.md) — why every framework registration needs an explicit `typeName` string literal to survive minification.
- [Application boot](../system/application-boot.md) — the dev-scan vs compiled-artefact hydration step in the boot sequence.

# Running your app

| | Command | What runs |
| --- | --- | --- |
| **Development** | `bun run dev` | The server from the app's source, started again on each change, and the Vite development server beside it for the front end |
| **Production** | `bun run build`, then `bun run start` | The built front end in `public/build/`, served by the built server bundle, `dist/main.compiled.js` |

These are the recommended commands. A production server can also run the app from its source, with no build of the server, when you need to: see [Running the source instead](#running-the-source-instead).

---

## In development

Develop with `bun run dev`, which runs [`voltis dev`](../console/dev.md):

```bash
bun run dev
```

- **It is the command to use whenever the app has a front end,** and for an app without one too, where it runs the server alone and restarts it on each change.
- **Open the address it prints:** `The application is at http://127.0.0.1:3000/.` That is the address the server listens on, which a new app sets to `127.0.0.1:3000` in `.env`. Vite prints an address of its own, which serves the front end's files to the pages, not the pages.
- **A change to a server file** (a controller, a view, a config file, anything under `modules/`, `shared/`, `config/`, `bootstrap/` or `public/`, and `main.ts`, `env.schema.ts` and `.env`) restarts the server, which finishes the requests in flight first, and then reloads the open pages.
- **A change to a browser file**, under a `resources/` folder, is Vite's: it updates the page in place, with no restart.
- **A server that fails to boot** is left stopped, with its error and the line it points at on the terminal, and the next save starts it again.
- **`Ctrl+C`** stops both.

`dev` starts no queue worker; on the default `sync` connection, jobs run inside the server and the restart covers them ([`voltis dev` — Queue workers](../console/dev.md#queue-workers)).

### Running the server alone

`bun voltis serve`, or `bun main.ts`, starts the server once, in the foreground, with no restarts and no Vite. Pages of an app with a front end then load its last build from `public/build/`, so build it first, with `bunx vite build` or `bun run build`, or they fail to find one. It is useful to check how the built front end behaves, and it is how a production server runs the app [from its source](#running-the-source-instead), when it does ([Serve and production](../console/serve-and-production.md)).

### Type-checking

Bun runs TypeScript without checking its types, and so does Vite's build. Check them yourself, as an editor does as you write:

```bash
bun run typecheck:server
```

checks the server's code, and

```bash
bun run typecheck:resources
```

checks the browser's code, `.vue` files included ([What browser code may import](../frontend/browser-and-server-code.md#the-type-checks)).

Both checks read the framework's types from the declaration files the installed `voltis` package carries, and none of its source. So the type-checking settings in `tsconfig.json` are yours to change: a stricter one, such as `noUncheckedIndexedAccess` or `exactOptionalPropertyTypes`, reports errors in your own code and never inside the framework.

The settings that say how code is compiled are different. Bun reads `tsconfig.json` when it runs the app, and it compiles the framework's files by it too. Keep `target`, `module` and `moduleResolution` as the app was made with them, and never set `useDefineForClassFields` to `false`: it changes how the framework's classes are compiled, and the framework is not tested that way.

### In a container, and on macOS

`dev` runs on Ubuntu Linux and macOS, on the machine or in a container. In a container, the server listens on `APP_HOSTNAME=0.0.0.0`, both ports are published, and `server: { host: true }` is uncommented in `vite.config.ts`. `APP_URL` is the address the browser uses in each environment, so it differs between a container and a Mac; set it in the environment to switch:

```bash
APP_URL=http://127.0.0.1:3000 bun voltis dev --vite-port=5183
```

The details, and why the address is never read from the request, are on [`voltis dev` — In a container, and on macOS](../console/dev.md#in-a-container-and-on-macos).

---

## In production

Build the app, and run the bundle the build makes: this is the recommended way to run an app in production. Running the app's source is there too, for when a build does not suit you ([Running the source instead](#running-the-source-instead)).

### Build

```bash
bun run build
```

runs `bun voltis build --minify`, which:

1. builds the front end with Vite, when the app has a `vite.config.ts`, into `public/build/`, minified. A front end that fails to build stops the command;
2. compiles what the server bundle needs to find the app's classes without reading its source;
3. bundles the server, the framework included, into `dist/main.compiled.js`.

Build on the machine, or in the image, at the same absolute path the app runs from. See [Production builds](../deployment/production-builds.md).

### Ship

The server needs, beside the bundle:

```tree
dist/main.compiled.js    ← the server
public/                  ← the files it serves, the front end's build in public/build/ among them
config/                  ← every config file, which the bundle does not hold
env.schema.ts
tsconfig.json            ← the app's @ aliases, which a config file may import through
modules/                 ← the app files a config file imports: the starter kit's
                           config/auth.ts imports its page paths from modules/Users/
node_modules/            ← the framework, which the config files import from disk:
                           bun install --production, on the server or in the image
package.json             ← what that install reads
database/migrations/     ← the app's migrations, which db:migrate reads on the server
.env                     ← or the variables set by the environment
storage/                 ← writable: logs and the running server's files
```

Ship `dist/` and `public/` from the same build: the server reads the front end's manifest from `public/build/` as it starts, and a manifest it cannot read stops it. The full list, and the deployment checklist, are on [Config and env in production](../deployment/config-and-env-in-production.md).

### Run

When the release adds migrations, run them before it starts, since its code expects the new tables: back up the database, see what will run with `bun dist/main.compiled.js db:migrate --dry-run`, then run `bun dist/main.compiled.js db:migrate` ([Migrations — Deploying a release with migrations](../database/migrations.md#deploying-a-release-with-migrations)).

From the app's root, with `APP_ENV=production` set in `.env` or the environment, in one of these ways:

- **In the foreground:** `bun run start`, which runs `bun dist/main.compiled.js`: the bundle serves when given no command, until `Ctrl+C` or a `SIGTERM` stops it with its [graceful shutdown](../system/shutdown.md).
- **In the background:** `bun voltis server:start --dist` starts the bundle detached and manages it: `server:status` shows it, `server:restart --dist` restarts it, and `server:stop` stops it ([Detached server management](../console/detached-server.md)).
- **Under a process manager** (systemd, Docker, Kubernetes): give it `bun dist/main.compiled.js`, in the foreground, and let the manager restart and stop the server. Not a background start, which exits once the server is running, so the manager would take the service for ended.

Queue workers run the same ways: `bun dist/main.compiled.js queue:work` in the foreground or under a process manager, and `bun voltis queue:start --dist` in the background, under the supervisor ([Running in production](../queue/production.md)).

### Running the source instead

A production server can run the app from its source, as `bun main.ts` runs it in development, with nothing built but the front end. It is the manual way, for when building the server does not suit a deploy; the bundle stays the recommended one.

| | The bundle (recommended) | The source |
| --- | --- | --- |
| **Build** | `bun run build`: the front end and the server bundle | The front end only, `bunx vite build` |
| **Run** | `bun dist/main.compiled.js`, or `bun voltis server:start --dist` | `bun voltis serve`, or `bun voltis server:start` |
| **What ships** | `dist/main.compiled.js`, beside the files the bundle does not hold | The app's root, with its dependencies installed |
| **As it boots** | The classes are read from the bundle | The source is read for the app's classes, as in development |
| **Commands** | `bun dist/main.compiled.js <command>` | `bun main.ts <command>` |

**Build the front end,** when the app has one:

```bash
bunx vite build
```

writes it to `public/build/`, minified, as `bun run build` does, and builds nothing else. Vite is one of the app's development dependencies, so build where those are installed: on the machine you deploy from, or in the image before the production install.

**Ship the app's root** as it is in development:

```tree
main.ts
bootstrap/
modules/
shared/
config/                  ← every config file
database/migrations/     ← the app's migrations, which db:migrate reads on the server
env.schema.ts
tsconfig.json            ← Bun reads the app's @modules/* and other aliases from it
package.json
bun.lock
public/                  ← the files it serves, the front end's build in public/build/ among them
.env                     ← or the variables set by the environment
storage/                 ← writable: logs, the running server's files, and what the boot read from the source
```

and install its dependencies there:

```bash
bun install --production
```

**Run** from the app's root, with `APP_ENV=production` set, in one of these ways:

- **In the foreground:** `bun voltis serve`, until `Ctrl+C` or a `SIGTERM` stops it ([Serve and production](../console/serve-and-production.md)).
- **In the background:** `bun voltis server:start` starts the server detached and manages it: `server:status` shows it, `server:restart` restarts it, and `server:stop` stops it ([Detached server management](../console/detached-server.md)).
- **Under a process manager** (systemd, Docker, Kubernetes): give it the entry, `bun main.ts`, which serves when given no command, and let the manager restart and stop the server. Not `bun voltis serve`, which runs the server as a child of Bun's script runner, so the process the manager watches would not be the server itself ([Running in production — Run the entry, not `bun voltis`](../queue/production.md#run-the-entry-not-bun-voltis)); and not a background start, which exits once the server is running, so the manager would take the service for ended.

Queue workers run the same ways: `bun voltis queue:work` in the foreground, `bun voltis queue:start` in the background, under the supervisor, and `bun main.ts queue:work` under a process manager ([Running in production](../queue/production.md)).

### From a Git checkout on the server

A deploy can also be a checkout of the app's repository on the server itself, built where it runs. It is one of the options, not the recommended way, and either way of running works from it. Built in place, nothing is moved: `dist/` and `public/build/` are written inside the checkout, beside `config/`, `env.schema.ts`, `.env` and `storage/`.

**Once, on a new checkout,** create the environment file, which is not in the repository, then set the production values in it (`APP_ENV=production`, `APP_URL`, the database's):

```bash
cp .env.example .env
```

```bash
bun voltis key:generate
```

**On each deploy,** fetch the code and install its dependencies, all of them, since the build needs Vite:

```bash
git pull
```

```bash
bun install
```

then build, one way or the other:

```bash
bun run build          # the bundle and the front end
```

```bash
bunx vite build        # the front end alone, to run the source
```

When the release adds migrations, run them now, after the build and before the restart, since the new code expects the new tables. Back up the database first, then see what will run, then run them ([Migrations — Deploying a release with migrations](../database/migrations.md#deploying-a-release-with-migrations)):

```bash
bun voltis db:migrate --dry-run
```

```bash
bun voltis db:migrate
```

Then restart the server as soon as the build and any migrations are done, since the running server keeps the manifest it read as it started, and the build replaces the files that manifest names. For a server and workers started in the background ([Detached server management](../console/detached-server.md), [The supervisor](../queue/supervisor.md)):

```bash
bun voltis server:restart      # add --dist for the bundle
```

```bash
bun voltis queue:restart       # the workers under the supervisor
```

Under a process manager, restart the service instead. On a new checkout, start the server the first time in any of the ways under [Run](#run) for the bundle, or under [Running the source instead](#running-the-source-instead) for the source.

### What differs from development

Whichever way the app runs in production:

- **The front end is the build.** The manifest is read once, as the server starts; no Vite development server is looked for, and the content security policy is never widened for one, whatever files are on disk.
- **Cookies are `Secure`,** with `APP_ENV=production`.
- **Nothing restarts the server on a change:** a change to the app's code or config, or a new public file, is used only after a restart.

---

## The Bun version

This version of Voltis supports Bun `>=1.5.0 <1.6.0`: Bun 1.5.0 and every later 1.5 release. Voltis's own tests run on Bun 1.5.0.

A new app's `package.json` names it in two places:

- **`engines.bun`** holds the supported range.
- **`@types/bun`** is pinned to the version Voltis is tested on, so the types match the Bun the app runs on.

Which Bun your machines and servers install is yours to manage: a new app ships no version file for it.

As it boots, the app checks the Bun it is running on against the range the installed `voltis` package declares. Nothing in the app sets that range:

- **A Bun older than the range is refused.** The boot fails with `UnsupportedBunVersionError`, which names the running version and the range. Voltis relies on fixes that the range's first version has.
- **A Bun newer than the range, such as Bun 1.6, boots with a warning** on the `Application` channel. Voltis was not tested on it, so try your app there before you rely on it.

The commands that run without booting the app, such as `build` and the generators, do not check.

When you upgrade Voltis to a version that supports a newer Bun, change the two together.

---

## An app without a front end

An app that serves only an API, or only server-rendered pages, has no front end to build. The Vite config file is the switch: with no `vite.config.ts` in the app's root, `dev` runs the server alone and `build` builds the server alone, and each says so:

```
No Vite config file (vite.config.ts) in the application's root, so there is no front end to serve: the server runs alone.
No Vite config file (vite.config.ts) in the application's root, so there is no front end to build.
```

Every new app is a Vue app, so remove the front end by hand:

- `vite.config.ts` and `tsconfig.resources.json`, and the line in `tsconfig.json` that names `tsconfig.resources.json`;
- the `resources/` folders, `modules/Welcome/resources/`, `modules/Users/resources/` and `shared/resources/`;
- the shell: `shared/Interface/Views/AppShellView.ts`, `shared/Interface/Controllers/AppShellController.ts` and `shared/Interface/Routes/shell.routes.ts`, with its `registerShellRoutes()` call in `shared/SharedModule.ts`, the shell's route in `modules/Welcome/Interface/Routes/welcome.routes.ts`, and the Users module's page routes, `registerPageRoutes()` in `modules/Users/Interface/Routes/users.routes.ts`;
- the route the browser's client asks for a CSRF token: `shared/Interface/Routes/csrf.routes.ts`, with its `registerCsrfTokenRoutes()` call in `shared/SharedModule.ts`. A server-rendered form carries its token in a hidden field instead ([Views — Forms](../views/forms.md#the-csrf-token));
- the front end's dependencies in `package.json` (`vue`, `vue-router`, `vite`, `@vitejs/plugin-vue`, `vue-tsc`) and its `typecheck:resources` script;
- then answer `/` some other way, with a route of your own.

A server-rendered app keeps its views in `Interface/Views/` and can still load a script or a stylesheet with `assets()` later, by adding a `vite.config.ts` back. The starter kit's sign-in pages are Vue pages, so such an app signs people in from views of its own, over the same framework calls ([Server-rendered sign-in pages](../auth/server-rendered-pages.md)).

---

## Related

- [`voltis dev`](../console/dev.md) — everything `dev` does: restarts, the reload, stopping, containers.
- [Production builds](../deployment/production-builds.md) — `voltis build` and what it produces.
- [Config and env in production](../deployment/config-and-env-in-production.md) — what a server needs, and the deployment checklist.
- [Assets and Vite](../frontend/assets-and-vite.md) — the front end in development and from a build.
- [Serve and production](../console/serve-and-production.md) — `voltis serve`, and commands from the bundle.
- [Quick start](./quick-start.md) — the first run, and a first page.
- [Installation](./installation.md) — making an app with `bun create voltis`, and upgrading Voltis.

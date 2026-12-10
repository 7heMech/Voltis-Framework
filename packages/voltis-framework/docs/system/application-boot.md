# Application Boot

This page is the single, ordered walkthrough of what happens between
`new Application(...)` and a server accepting traffic. It is the spine that ties
together two narrower views of the same sequence:

- [Loading sequence](../config/loading-sequence.md) — the same boot seen through
  the **config tree's** assembly (its six numbered phases).
- [Modules](../core-concepts/modules.md) — the same boot seen through a
  **userland module's** lifecycle (`config()` → `register()` → `events()` →
  `schedule()` → `boot()`).

This page does not renumber those; it shows the whole timeline they sit inside.

## The two calls

A Voltis app is booted and served with two calls:

```ts
// Illustrative bootstrap.
const application = new App({ basePath: import.meta.dir });

await application.boot();   // wire everything: config, modules, container, routes
application.run();          // bind the HTTP listener and start accepting traffic
```

`boot()` does all the assembly; `run()` binds the socket. The split matters:
`app.serverUrl` and `app.serverPort` are only readable **after `run()`** (a
booted-but-not-run app throws on both), because the bound address does not exist
until the listener is up.

An app's shipped `main.ts` makes one call instead,
`process.exit(await app.runFromCommandLine())`, which makes both with no
arguments and runs a console command with them, booting the app first unless
the command is one of the framework's bootless commands, such as `queue:stop`
([The two dispatch tiers](../console/serve-and-production.md#the-two-dispatch-tiers)).
An entry that starts queue workers must hand each worker's lease thread over
before it boots anything: the thread re-runs the entry file that started the
worker, and `runFromCommandLine()` and `bun voltis` both hand it over first. A
worker started from an entry that boots without doing so takes no job: its
lease thread is refused with `LeaseThreadBootRefusedError`, whose message says
what to change ([Workers](../queue/workers.md)).

## Before boot — the constructor

`new Application(...)` runs synchronously and does three things:

1. **Stands up a phase-1 console logger** so anything during boot can log. This
   sets the global logger; `log()` works from here on.
2. **Publishes the global `Application`** — `app()` returns this instance
   immediately, even before `boot()`.
3. **Registers each kernel definition.** Every kernel passed via the `kernels`
   option (`http`, `job`, `console`) has its `register()` called — this is where
   a userland `HttpKernel`'s declared global middleware and exception-handler
   mappings flow onto the application. See [Kernels](./kernels.md).

Accessing `app.container` or `app.config(...)` at this point throws — neither
exists until `boot()` has run.

## During `boot()`

`boot()` is async and proceeds in this order:

1. **Load configuration** — the config bootstrapper validates `env.schema.ts`
   against the environment, loads and merges every `config/*.ts` file, and
   publishes the global config tree. `config()` works from here on. (This is
   Phase 1 of the [loading sequence](../config/loading-sequence.md).)
2. **Fail-loud config guards** — required files are checked immediately and a
   missing one throws a file-specific error rather than failing later as an
   opaque `undefined`: `AppConfigMissingError` (missing `app.hostname` / `app.port`),
   `LoggingConfigMissingError`, `CorsConfigMissingError`. The optional
   `app.shutdown` block is resolved here too — a malformed timeout throws
   `InvalidShutdownTimeoutError` (see [Graceful shutdown](./shutdown.md#configuration)) —
   and so is `app.unhandledRejections`, where a value other than `'log'` or
   `'exit'` throws `InvalidUnhandledRejectionPolicyError` (see
   [Uncaught failures](./uncaught-failures.md#appunhandledrejections)).
   The logger is then reconfigured from `config/logging.ts`, and CORS from
   `config/cors.ts`. A production app (`app.environment` is `production`)
   that boots with `app.debug` on is warned about on the `Application`
   channel, in every process it boots in: debug mode is for development.
3. **Run each kernel definition's `boot()`** — the post-config hook on the
   userland kernels, before the system kernel takes over.
4. **Build and boot the system kernel**, which performs the module-and-container
   assembly below.

### Inside the system kernel

This is the heart of boot. It runs in a fixed order:

1. **Hydrate the dependency map** — from the compiled artefacts when the app
   runs from a bundle, and otherwise from an AST scan of the source tree.
2. **Create the service container.**
3. **Register framework singletons** — `Application`, `ConfigRepository`,
   `Router`, and the middleware registries.
4. **Framework modules' `register()`** — each `FrameworkModule` wires its
   injectable services. The Hashing, Encryption, and Database managers are
   constructed and bound here, so `Hash.*`, `Lockbox.*`, and `DB.*` / `db()`
   work from this point. See
   [Framework modules](../architecture/framework-modules.md). Once the last
   has registered, the seam framework modules take their event dispatcher from
   is closed, before any userland module loads, so application code can never
   dispatch a framework event, such as the session's. See
   [Dispatching — Framework events](../events/dispatching.md#framework-events).
5. **Discover userland modules** — `modules/<Name>/<Name>Module.ts` and
   `shared/<Name>Module.ts` are found and loaded. A malformed module fails the
   boot loudly.
6. **Collect userland `config()` contributions** — each module's `config()`
   hook merges its namespace into the tree. **The config tree is fully assembled
   at this point** (Phase 4 of the loading sequence).
7. **Framework modules' `boot()`** — the post-config pass for eager,
   fully-merged-tree work.
8. **Userland modules' `register()`** — interface → concrete bindings.
9. **Userland modules' `events()`** — each module registers its listeners,
   subscribers and publications; registration then closes, so the listeners
   never change while the application runs.
10. **Userland modules' `schedule()`** — each module declares the jobs it runs
   on a timetable; registration then closes, so the schedule never changes
   while the application runs. A mistake in an entry fails the boot here.
11. **Validate the dependency graph** — `StructuralGraphValidator` walks the
   graph below every class binding (`bind()`, `transient()`, `singleton()`,
   `requestScoped()`), below every listener and subscriber class registered,
   and below every scheduled job class,
   and rejects missing bindings, circular dependencies, and
   unresolvable primitives there **at boot, not at first request**. A factory
   binding is not walked: its factory builds the instance itself. A dependency
   missing below a class no binding reaches — a controller, a command —
   surfaces when that class is first resolved (see
   [Dependency injection](../architecture/dependency-injection.md#why-this-design)).
12. **Register middleware groups and aliases** contributed by modules.
13. **Userland modules' `boot()`** — where modules register their routes, and
    where the module that declares the users table calls `Auth.configure()`.
    Once every module has booted, `Auth.configure()` is closed: a call after
    this throws `AuthConfiguredTooLateError` ([Setting up authentication](../auth/setting-up.md)).
14. **Compile the routes** into the matcher structures the runtime uses.
15. **Bind the server** — the server manager is constructed from `app.hostname`
    / `app.port` and prepared, but is **not yet listening**.

## During `run()`

`run()` starts the server, and only a server does these, so a command or a
queue worker, which serves no request, never pays for them:

1. **Refuse a second instance** of the app from the same directory.
2. **Read `public/`**, the list of [static files](../core-concepts/http/static-files.md)
   the server will serve, and warn of each `GET` route with no parameters
   that a file of the same path hides.
3. **Read the front-end build's manifest**, when there is one, so a manifest
   that cannot be used stops the server with `AssetManifestInvalidError`
   before it answers a request ([Assets and Vite](../frontend/assets-and-vite.md)),
   and warn when `app.url` has a path and the app has a front end.
4. **Check the routes against the session and auth,** with the routes as they
   will be served:
   - a route that keeps a session and can change something without the CSRF
     check is named in a warning on the `Session` channel
     ([CSRF protection](../session/csrf.md#where-it-runs));
   - a route that loads the signed-in user, in an app that never called
     `Auth.configure()`, stops the server with `AuthNotConfiguredError`;
   - in an app that called it, each auth mail class it named must be one the
     container can build, and a mail that carries links needs `app.url` set,
     or the server stops; in production, a mail sent inside the request, and
     an `app.url` that is not `https` on an app that signs users in, are each
     named in a warning on the `Auth` channel
     ([Going to production](../auth/going-to-production.md)).
5. **Start the bound listener** so the server begins accepting requests, and
   record the running instance under `storage/framework/`.

It registers `SIGTERM` / `SIGINT` handlers for [graceful shutdown](./shutdown.md),
and beside them the listeners for [uncaught failures](./uncaught-failures.md).
From here, every request flows through the [request lifecycle](../architecture/request-lifecycle.md).

## When the global accessors come alive

The `globalThis`-backed accessors become usable at different points in boot.
This table is the quick reference for "can I call X yet?":

| Accessor | Available from |
|---|---|
| `log()` | the constructor (phase-1 logger; reconfigured during `boot()`) |
| `app()` | the constructor |
| `config()` | after the config tree is loaded (early in `boot()`) |
| `Hash.*` / `Lockbox.*` | framework-module `register()` (inside the system kernel) |
| `Auth.*` / `Passwords.*` / `EmailVerification.*` / `MagicLinks.*` | framework-module `register()`; a call that needs the users table works once a module's `boot()` has called `Auth.configure()` |
| `app.container` | after `boot()` completes |
| `app.serverUrl` / `app.serverPort` | after `run()` |
| `Clock.now()` | always (lazily self-binds; no boot step required) |

## Fail-loud boot

Boot never silently defaults a required config file. Each config-reading
framework module validates its required keys and throws a module-specific
`*ConfigMissingError` the moment a file or key is absent. The full table of
which file is required by which module lives in
[Config and env in production](../deployment/config-and-env-in-production.md).
This is deliberate: a misconfigured app fails at boot with a clear, named error
rather than at the first request with an opaque one.

A file of the app's that cannot be parsed or compiled, a syntax error or a name
declared twice, fails the boot too. The fatal-error banner then shows the file,
its line and column, and the line of code with a marker under the column, read
from the file itself, with control characters removed:

```
  Unexpected ;

  at <app>/modules/Greeting/GreetingModule.ts:3:42

  3 |     public render() { return this.value +; }
    |                                          ^
```

Under [`voltis dev`](../console/dev.md) the server is left stopped with that
banner on the terminal, and the next save starts it again.

---

## Related

- [Loading sequence](../config/loading-sequence.md) — the config-tree view of this boot, with its six numbered phases and what each hook can read.
- [Modules](../core-concepts/modules.md) — the userland-module view: discovery, and the `config()` / `register()` / `events()` / `schedule()` / `boot()` lifecycle hooks.
- [Framework modules](../architecture/framework-modules.md) — how framework-owned services are registered and booted in the system-kernel steps above.
- [Kernels](./kernels.md) — the runtime-vs-definition distinction and how userland kernel declarations flow in during boot.
- [Request lifecycle](../architecture/request-lifecycle.md) — what the assembled framework does on every request once `run()` is called.
- [Graceful shutdown](./shutdown.md) — the teardown counterpart to boot.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the fail-loud required-config table.
- [Workers](../queue/workers.md) — the entry file a queue worker's lease thread starts from, and what it must do first.

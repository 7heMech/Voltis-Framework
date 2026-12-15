# Building an app with Voltis: guidance for AI agents

This is guidance for an AI agent building an application with Voltis. It ships with the framework, in `node_modules/voltis/agents/`, and each release of `voltis` updates it to match. It describes how to build an app, not how to work on the framework itself.

Voltis is a TypeScript framework for Bun: an HTTP server, a container, a database layer, events, a queue, mail, sign-in, server-rendered views and a Vue front end, built around domain-driven design and MVC. It is new, so little of it is in any model's training data, and it differs from other frameworks in ways that matter. Read this file, and the rule file for an area before working in it, rather than relying on what you know of other frameworks.

## The app at a glance

```tree
main.ts               ← the entry point: serves the app, or runs a console command
bootstrap/            ← creates the app and its kernels (HTTP, jobs, console)
config/               ← every setting, one file per area; the app does not start if one is missing
database/
  migrations/         ← plain SQL files that bun voltis db:migrate runs
env.schema.ts         ← every environment variable the app reads, typed and checked at boot
modules/
  <Name>/             ← one folder per feature, found when the app starts
    <Name>Module.ts   ← the module's entry: register() and boot()
    Domain/           ← business rules: entities, value objects, domain events
    Application/      ← use cases: handlers, services, contracts, jobs, listeners, mail
    Infrastructure/   ← tables, repositories, read models, adapters, the service provider
    Interface/        ← routes, controllers, requests, resources, views, commands
    resources/        ← the module's Vue pages, which run in the browser
shared/               ← the bases every module extends, and code no one module owns
public/               ← the only folder a browser can request files from
```

A new app has two modules: `Welcome`, the front page, and `Users`, the starter kit for signing people in.

## Commands

| Command | What it does |
| --- | --- |
| `bun run dev` | The server and Vite together, restarted on a change. |
| `bun run typecheck:server` | Checks the server's types. Bun runs code without checking its types, so run this after every change. |
| `bun run typecheck:resources` | Checks the front end's types. |
| `bun run build` | The production build: the front end into `public/build/`, the server into `dist/`. |
| `bun voltis list` | Every console command, including those the app's modules define. |
| `bun voltis create:<kind> <Name> -m <Module>` | Writes a file where it belongs: `table`, `repository`, `controller`, `request`, `resource`, `middleware`, `command`, `facade`. Prefer a generator to writing the file by hand. |
| `bun voltis schema:validate` | Checks every table declaration in a `Schema/` folder against the others. |
| `bun voltis db:migrate` | Runs the SQL files in `database/migrations/` that have not run yet. |
| `bun test` | Runs every `*.test.ts` file. |

## Habits from other frameworks that do not apply

- **No decorators, and no `reflect-metadata`.** The container reads each constructor's parameter types from the source. A dependency is a constructor parameter, typed to a class or to a contract interface.
- **No `Model` classes and no `save()`.** A table is declared with `table()` in `Infrastructure/Persistence/Schema/`. A repository hands out rows or entities, `stage()` marks a change, and `this.commit()` writes it.
- **No `process.env` or `Bun.env`.** Declare the variable in `env.schema.ts`, read it with `env()` in a `config/*.ts` file, and everywhere else with `config('namespace.key')`.
- **No `export default`.** Every class the framework finds (a module, controller, command, job, listener, mail class) is exported by name, or a production build cannot find it.
- **Never `.name` or `constructor.name`.** A production build renames classes. A class that appears in a message declares `public static readonly displayName`, written `public static override readonly displayName` where its base already declares one, as an exception's, a command's and a job's do.
- **No `req` and `res`.** A route handler takes one `context`: `context.request`, `context.response`, `context.session`, `context.user`.
- **Request input is read-only.** It is frozen. Validate it into a new object with a request class.
- **Domain and Application code never imports `voltis/http`.** It throws a domain or application exception, and the Interface layer decides the status.
- **The front end is Vue 3, built by Vite.** Browser code imports only `voltis/client` from the framework.

## Looking things up

The rule files are summaries: each holds the patterns an app needs most, and names the docs pages that hold the rest. Where a rule file and the docs or the source disagree, the docs and the source are right. Follow them, and tell the user what disagreed.

1. **The rule file for the area,** listed below.
2. **The docs,** in `node_modules/voltis/docs/`. `README.md` there is the index. Search them with grep: `grep -rn "paginate" node_modules/voltis/docs`.
3. **The source.** Each `voltis/<entry>` import is the `main.ts` named below, and its types are under `node_modules/voltis/dist/types/`.
4. **Context7, for Voltis,** when your tool has it.

**Check an API before you use it.** If you have not seen a method in this app or in the docs, find it in the docs or in its entry's `main.ts`. Do not assume it exists because another framework has one like it.

| Import | Docs, under `node_modules/voltis/docs/` | Source, under `node_modules/voltis/src/modules/` |
| --- | --- | --- |
| `voltis/http`, `voltis/routing` | `core-concepts/routing.md`, `core-concepts/controllers.md`, `core-concepts/middleware.md`, `core-concepts/http/` | `Http/main.ts`, `Http/Routing/main.ts` |
| `voltis/validation` | `validation/` | `Validation/main.ts` |
| `voltis/domain` | `core-concepts/domain-model.md` | `Domain/main.ts` |
| `voltis/application` | `core-concepts/application-layer.md` | `Application/main.ts` |
| `voltis/container`, `voltis/system` | `core-concepts/service-container.md`, `core-concepts/service-providers.md`, `core-concepts/facades-and-helpers.md`, `core-concepts/modules.md` | `Container/main.ts`, `System/main.ts` |
| `voltis/database` | `database/` | `Database/main.ts` |
| `voltis/pagination` | `pagination/` | `Pagination/main.ts` |
| `voltis/events` | `events/` | `Events/main.ts` |
| `voltis/job`, `voltis/queue` | `queue/` | `Job/main.ts`, `Queue/main.ts` |
| `voltis/mail` | `mail/` | `Mail/main.ts` |
| `voltis/auth` | `auth/` | `Auth/main.ts` |
| `voltis/session` | `session/` | `Session/main.ts` |
| `voltis/view` | `views/` | `View/main.ts` |
| `voltis/client`, `voltis/vite` | `frontend/` | `Client/main.ts`, `View/Vite/main.ts` |
| `voltis/config` | `config/` | `Config/main.ts` |
| `voltis/console` | `console/` | `Console/main.ts` |
| `voltis/logging` | `logging/` | `Logging/main.ts` |
| `voltis/exceptions` | `core-concepts/exceptions.md` | `ExceptionHandling/main.ts` |
| `voltis/datetime` | `datetime/` | `DateTime/main.ts` |
| `voltis/hashing`, `voltis/encryption` | `hashing/`, `encryption/` | `Hashing/main.ts`, `Encryption/main.ts` |
| `voltis/utilities` | `utilities/` | `Utilities/main.ts` |

**Pages to start with:** `getting-started/quick-start.md`, `getting-started/project-structure.md`, `architecture/ddd-and-mvc.md`, `architecture/module-structure.md`, `core-concepts/application-layer.md` and `security/staying-secure.md`.

## What is not built yet

The docs describe what Voltis does today, and a section's overview page, or its *Not here yet* page, says what is planned and what to do meanwhile. If the docs do not describe a feature, Voltis does not have it. Tell the user so. Do not invent an API, imitate one with a workaround, or add a package that replaces part of the framework without asking.

## Before you finish a task

- Run `bun run typecheck:server`, and `bun run typecheck:resources` when you changed the front end.
- Run `bun voltis schema:validate` when you changed a table declaration.
- Go through the security checklist in `rules/voltis-security.md`.
- Run the tests the change reaches with `bun test`.

## The rule files

Each line names a file in `node_modules/voltis/agents/rules/`. Read a file before working in its area.

- @rules/voltis-app-structure.md — the layers, what each may import, where every kind of file goes, and the names. Read before creating any file.
- @rules/voltis-domain-model.md — entities, aggregate roots, value objects, identities, domain events and exceptions, and dates.
- @rules/voltis-application-layer.md — actions and queries with their handlers, services, contracts, DTOs, committing, and `Result` against throwing.
- @rules/voltis-container-and-facades.md — injection, bindings, service providers, lifetimes, facades, and code that survives a production build.
- @rules/voltis-http.md — routes, controllers, requests and validation, resources, middleware, and exception handlers.
- @rules/voltis-database.md — tables, repositories, the unit of work, read models, the query builder and migrations.
- @rules/voltis-events-jobs-and-mail.md — events and listeners, jobs, the queue, the schedule, and mail.
- @rules/voltis-auth-and-sessions.md — users and sign-in, the auth middleware, the session, and the `Users` module.
- @rules/voltis-front-end.md — Vue pages, routes on both sides, `voltis/client`, what browser code may import, and server views.
- @rules/voltis-config-and-console.md — the environment and config, commands and generators, logging, building and deploying.
- @rules/voltis-security.md — the checklist to go through before finishing any task.
- @rules/voltis-testing.md — testing an app with Bun's test runner today, and what is not built yet.

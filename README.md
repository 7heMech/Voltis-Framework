<p align="center">
  <img src=".github/assets/voltis-framework-logo-v2.png" alt="Voltis Framework" width="880"/>
</p>

<br/>

## What is Voltis?

Voltis is a framework based on TypeScript and powered by Bun.js - It runs on a modular architecture so each feature is focused and separated from one another. The framework still brings everything together to create an expressive and elegant public facing structure and API.

The key focus for Voltis is speed and features. Voltis is designed to be fast, flexible and very opinionated - Voltis has been designed so that you just follow the conventions and not have to worry about structure or best practices because, Voltis has already solved this for you.

Voltis is a full-stack web framework for the TypeScript world and designed to be used to write small web apps, all the way to high traffic web apps or servers.

## Core values

- Voltis is built for every app, not for one: each feature is a framework component with a clear public API, never a one-off.
- Structure and architectural consistency are critical.
- Voltis has taken a lot of inspiration from PHP frameworks and their expressive nature, so a lot of similarities follow in this framework.
- Voltis has a focus on being very async based, making the most of server resources and having a huge interest in threading, asynchronous design and event driven development.
- Security comes first: defaults lean to the safe choice, and a missing config file or a malformed setting stops the app at boot rather than failing quietly later.

## What does the name Voltis mean?

Voltis is a combination of two words. The first one being "Voltage", this links to electricity and resembles the framework's focus on performance, being reactive, modern and powerful. And the second word is "Artis", a Latin word meaning "Craft". The second word links to the idea of "crafting" something with Voltis.

## Documentation

The documentation lives in this repository, beside the framework's code, in [`packages/voltis-framework/docs/`](./packages/voltis-framework/docs/). It is written as the framework is built, and its [full index](./packages/voltis-framework/docs/README.md) lists every page. It will also be published as a documentation site, coming soon; until then, every link below opens the page in this repository.

<!-- TODO: link the documentation site here, and point each link below at its page on the site, once the site is live. -->

### Getting started

- [Quick start](./packages/voltis-framework/docs/getting-started/quick-start.md) — from a new app's first run to a Vue page of your own.
- [Running your app](./packages/voltis-framework/docs/getting-started/running-your-app.md) — developing with `bun run dev`, building for production, and type-checking.
- [Project structure](./packages/voltis-framework/docs/getting-started/project-structure.md) — where everything in an app lives, and what a new app starts with.
- Installation — *coming soon*.

### Architecture

- [Domain-driven design and MVC](./packages/voltis-framework/docs/architecture/ddd-and-mvc.md) — the two ideas an app's structure is built on, and where each kind of code goes.
- [Module structure](./packages/voltis-framework/docs/architecture/module-structure.md) — a module's layers, and which layer may import which.
- [Request lifecycle](./packages/voltis-framework/docs/architecture/request-lifecycle.md) — the path one request takes through the framework.
- [Dependency injection](./packages/voltis-framework/docs/architecture/dependency-injection.md) — how the container builds your classes from their types, with no decorators.

### Building an app

- [Core concepts](./packages/voltis-framework/docs/README.md#core-concepts) — routing, middleware, controllers, requests and responses, the domain model, the application layer and the service container.
- [The front end](./packages/voltis-framework/docs/frontend/index.md) — a Vue 3 single-page application in TypeScript, built with Vite.
- [Views](./packages/voltis-framework/docs/views/index.md) — HTML rendered on the server: templates, layouts, components and forms.
- [Validation](./packages/voltis-framework/docs/validation/index.md) — schemas, form requests and rules.
- [Configuration](./packages/voltis-framework/docs/config/index.md) — config files and the validated environment.
- [Console](./packages/voltis-framework/docs/console/index.md) — commands, generators and `voltis dev`.
- [Date and time](./packages/voltis-framework/docs/datetime/index.md) — dates, times, durations and time zones.
- [Pagination](./packages/voltis-framework/docs/pagination/index.md) — splitting a JSON response's rows into pages.
- [Utilities](./packages/voltis-framework/docs/README.md#utilities) — small value types for app code, such as `Result` and `ByteSize`.

### Data and background work

- [Database](./packages/voltis-framework/docs/database/index.md) — PostgreSQL: running SQL, table declarations, the query builder and the ORM.
- [Events](./packages/voltis-framework/docs/events/index.md) — application, domain and framework events, and the listeners that react to them.
- [Jobs and queues](./packages/voltis-framework/docs/queue/index.md) — background jobs, workers, retries and scheduling.
- [Mail](./packages/voltis-framework/docs/mail/index.md) — mail classes and views, queued mail and SMTP.

### Users and security

- [Sessions](./packages/voltis-framework/docs/session/index.md) — the session, flash data and CSRF protection.
- [Authentication](./packages/voltis-framework/docs/auth/index.md) — users, signing in, passwords, magic links and email verification.
- [Staying secure](./packages/voltis-framework/docs/security/staying-secure.md) — keeping an app secure, with links to each section's security pages.
- [Hashing](./packages/voltis-framework/docs/hashing/index.md) — password hashing and general-purpose hashes.
- [Encryption](./packages/voltis-framework/docs/encryption/index.md) — encryption, signing and key rotation.

### Running in production

- [Deployment](./packages/voltis-framework/docs/README.md#deployment) — production builds, HTTPS and TLS, and config and environment variables in production.
- [Logging](./packages/voltis-framework/docs/logging/index.md) — channels, transports, request logging and hiding secrets.
- [System](./packages/voltis-framework/docs/README.md#system) — how an app boots, its kernels, and graceful shutdown.
- [Servers](./packages/voltis-framework/docs/servers/http.md) — the HTTP server.

## Internal framework testing

This section is for working on Voltis itself. To test an app built on Voltis, see the *Testing* page of each module in the documentation; test helpers for apps, such as fakes for the queue, events and mail, are not here yet.

Voltis tests itself with Bun's built-in test runner. Bun does not check types, so a passing run says nothing about them: run `bun run typecheck` as well.

### Where the tests live

| Tier | Where | What it tests |
| --- | --- | --- |
| Unit and integration | `packages/voltis-framework/src/modules/<Module>/tests/`, in `Unit/`, `Integration/`, and sub-areas such as `Http/tests/Routing/` | one module's classes, alone and working together |
| Live | `tests/Live/` in the Database, Queue, Session, Mail and Auth modules | those modules against a real PostgreSQL server |
| Feature | `packages/voltis-framework/tests/Feature/`, in files ending `.feature.test.ts` | the assembled framework from the outside: a real `Application.boot()` and real HTTP requests |

- **The live tiers** need PostgreSQL on `localhost:5432`, with the user `voltis` and a `voltis_test` database, which the [development container](./docker/README.md) provides. They run only through their own commands, never as part of `test:all`.
- **Slow cases**, those that take more than about half a second, are skipped unless `VOLTIS_TEST_SLOW=true` is set, which the `:slow` commands do.
- **The unit, integration and live tests run their files in parallel**, each in a process of its own. The feature tier runs its files one after another, since they share the same fixture apps.

### Commands

Run these from the repository root.

| Command | What it runs |
| --- | --- |
| `bun run test:changed` | only the unit and integration test files a change reaches through its imports |
| `bun run test:all` | every unit and integration test |
| `bun run test:all:slow` | the same, with the slow cases |
| `bun run test:all:serial` | the same tests in one process, one file at a time, for a failure that depends on the order of files |
| `bun run test:feature:all` | the feature tier |
| `bun run test:feature:all:slow` | the feature tier, with the slow cases |
| `bun run test:live` | every live tier, six files at a time |
| `bun run test:full` | every tier: unit and integration, then feature, each with the slow cases, then every live tier |
| `bun run typecheck` | `tsc` over the framework's source and its tests |
| `bun run lint` | ESLint over the repository |
| `bun run test:e2e:build` | builds the example app with `--minify` and starts it as a deployment does |
| `bun run test:coverage` | every unit and integration test, with Bun's coverage report |

For one module at a time:

- `test:http`, `test:routing`, `test:middleware`, `test:config`, `test:system`, `test:container`, `test:console`, `test:logging`, `test:pagination`, `test:hashing`, `test:database`, `test:auth`, `test:domain`, `test:application`, `test:events`, `test:mail`, `test:view`, `test:client`, `test:storage`, `test:job`, `test:queue`, and `test:internal` for the shared test helpers. `test:http:only` leaves out the Http module's sub-areas, and `test:hashing:slow` adds the Hashing module's slow cases.
- A module with no script runs with `bun test --parallel src/modules/<Module>/tests`, from `packages/voltis-framework`.
- Each live tier has a command of its own: `test:database:live`, `test:queue:live`, `test:session:live`, `test:mail:live` and `test:auth:live`. Each has a `:keep` variant that leaves the test schemas in place afterwards, to inspect.

While working, run `test:changed` or the module's own script. Before calling a change done, run `test:all`, `test:feature:all` and `typecheck`, and the live tier of each module the change touched.

> Coverage note: Bun's `All files` metric includes files loaded during the test run (excluding ignored paths), not every file in the repository.
> Files with no tests that are never imported yet will not appear in the report until they are exercised.

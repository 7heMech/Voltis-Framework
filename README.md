<p align="center">
  <img src=".github/assets/voltis-framework-logo-v2.png" alt="Voltis Framework" width="880"/>
</p>

<br/>

## What is Voltis?

Voltis is a framework based on TypeScript and powered by Bun.js - It runs on a modular architecture so each feature is focused and separated from one another. The framework still brings everything together to create an expressive and elegant public facing structure and API.

The key focus for Voltis is speed and features. Voltis is designed to be fast, flexible and very opinionated - Voltis has been designed so that you just follow the conventions and not have to worry about structure or best practices because, Voltis has already solved this for you.

Voltis is a full-stack web framework for the TypeScript world and designed to be used to write small web apps, all the way to high traffic web apps or servers.

## Key contributor details
This is a framework, not an application.
Structure and architectural consistency are critical.

Voltis has taken a lot of inspiration from PHP frameworks and their expressive nature, so a lot of similarities follow in this framework.

Voltis has a focus on being very async based, making the most of server resources and having a huge interest in threading, asynchronous design and event driven development.

## What does the name Voltis mean?
Voltis is a combination of two words. The first one being "Voltage", this links to electricity and resembles the frameworks focus on performance, being reactive, modern and powerful. And the second word is "Artis", a Latin word meaning "Craft". The second word links to the idea of "crafting" something with Voltis.

## Documentation

Framework documentation lives in `packages/voltis-framework/docs/`.

- [`docs/README.md`](./packages/voltis-framework/docs/README.md) — documentation index and table of contents

### Structure

- `docs/getting-started/` — a quick start, running your app in development and production, and project structure (the userland tree, and what a new app starts with); installation is coming soon
- `docs/frontend/` — the front end, a Vue 3 single-page application in TypeScript (pages and routing, data and forms, the browser client, what browser code may import, assets and Vite, building with Vue, web analytics, what is not here yet)
- `docs/views/` — server-rendered views (templates, layouts and components, escaping, sanitising HTML, security and the content security policy, forms, links and redirects, error pages, errors)
- `docs/architecture/` — framework architecture, conventions, domain-driven design and MVC (the ideas behind an app's structure, and where each part lives), module structure (a module's layers and which may import which), request lifecycle, dependency injection and framework-module internals
- `docs/core-concepts/` — core framework features (routing, advanced routing, named routes, url generation, signed urls, redirects, middleware, controllers, requests, the domain model, the application layer, facades & helpers, http: request/response/resources/response streaming/server-sent events/request body streaming/input transforms/input expansion/cookies/context/headers/security headers and the content security policy nonce/static files/caching and the private default/cors/vary)
- `docs/database/` — database module (configuration, running direct SQL, `table()` declarations with their own `schema/` pages — column types, keys and relations, constraints and indexes, schema files, `schema:validate` — the typed query builder with its own `query-builder/` pages — reading, writing, upserts and merge, locking, streaming and pagination, the soft-delete read filter, encrypted columns — the ORM with its own `orm/` pages — a guided walkthrough building a module, table and aggregate repositories, relations, the unit of work, soft deletes, timestamps and optimistic locking, upserts, working at scale, where state lives, safety — transactions, batch statements, tagged templates, values and types, connections, read/write splitting, pooling, monitoring, TLS, errors)
- `docs/events/` — events module (application, domain and framework events, listeners and subscribers, the `events()` hook, dispatching, publishing between modules, events after a commit, where deliveries run, testing, errors)
- `docs/session/` — sessions (using the session, typed schemas, flash data and redirects, users and devices, managing sessions, storage and saving, concurrency and the lock, security, CSRF protection, session events, configuration, commands and pruning, testing, errors)
- `docs/auth/` — authentication (a quick start, setting up, the starter kit, protecting routes, the users table, signing in and out, creating and deleting users, passwords, magic links, email verification, changing an email address, auth mail, signing in as another user, streams, transactions, events, configuration, errors, security, going to production, recipes, server-rendered sign-in pages, testing, what is not here yet)
- `docs/queue/` — jobs and queues (job classes, queueing and its options, the `sync` and `database` drivers, workers, the supervisor, failures and retries, inspecting the queue, scheduling, where jobs run, production, testing, errors)
- `docs/mail/` — sending email (mail classes, mail views and designing an email, attachments and embedded images, queueing and retries, mail and transactions, mail events, the mail history, previewing, configuration and SMTP providers, going to production, testing, errors)
- `docs/pagination/` — pagination module (paginating requests, the JSON envelope, page objects, links and URLs, configuration, errors)
- `docs/config/` — configuration
- `docs/logging/` — logging module (levels and channels, transports, formatters, processors, hiding secrets in every record, request logging)
- `docs/validation/` — validation module
- `docs/hashing/` — password hashing and general-purpose hashing (`Hash`, `Hasher`)
- `docs/encryption/` — symmetric encryption (`Lockbox`), signing, key rotation, AAD, per-purpose keys, drivers
- `docs/datetime/` — datetime module
- `docs/console/` — the command-line channel (commands, signatures, IO, prompts, generators, key management, `voltis dev`, serve, detached server management)
- `docs/utilities/` — userland value primitives (`Result`, `ByteSize`, `StringLeafWalker`, `BracketKeyExpander`, `PromiseSettlement`, `PrototypeSafeJson`, `PlainDataCodec`)
- `docs/security/` — staying secure: quick tips for keeping a Voltis app secure, linking each section's security pages
- `docs/servers/` — server module (HTTP runtime)
- `docs/system/` — system and bootstrapping
- `docs/deployment/` — production builds, HTTPS and TLS behind a proxy or Cloudflare, env/config handling, minification safety

Documentation is written alongside framework development and is designed to be migrated to a dedicated documentation site in the future.

## Internal Framework Testing

Voltis uses Bun’s built-in test runner for internal framework testing.

Tests are organised per module and live alongside the framework code inside `packages/voltis-framework/src/modules/`:

- `packages/voltis-framework/src/modules/Http/tests/`
- `packages/voltis-framework/src/modules/Database/tests/`
- `packages/voltis-framework/src/modules/Session/tests/`
- `packages/voltis-framework/src/modules/System/tests/`

Each module contains its own `Unit/` and `Integration/` tests, with sub-areas grouped by feature or component when needed, such as `Http/tests/Routing/`.

Above the module-local tiers sits a third, **global feature-test tier** at `packages/voltis-framework/tests/Feature/` — a sibling of `src/`, not inside any module. Feature tests are black-box: they boot the assembled framework through its public API (a real `Application.boot()`, real HTTP requests over an ephemeral port) and assert its external surface rather than any single module's internals. They use the `*.feature.test.ts` suffix to set them apart from the module-local `*.test.ts` files.

Run the current internal framework test scripts from the repository root:

- `bun run test:full` - every tier in one run: the module-local suite and the feature tier, each with its slow cases, then every live tier; it leaves out the type-check and the build smoke test, and needs the live tiers' PostgreSQL database
- `bun run test:all` - run all module-local tests (Unit + Integration under `src/modules`), their files in parallel; note this does **not** include the feature tier
- `bun run test:all:serial` - the same module-local tests in one process, one file after another, for a failure that depends on the order of files
- `bun run test:changed` - only the module-local test files a change reaches through its imports, in parallel
- `bun run test:all:slow` - the same module-local suite with the slow gate open (`VOLTIS_TEST_SLOW=true`), including the wall-clock-bound cases skipped by default
- `bun run test:feature:all` - run the global feature-test tier in `tests/Feature/` (its own command, since `test:all` covers `src/` only)
- `bun run test:feature:all:slow` - the feature tier with the slow gate open
- `bun run test:live` - every module's live tier against a real PostgreSQL server (the dev container's `voltis_test` database), six files at once; `test:database:live`, `test:queue:live`, `test:session:live`, `test:mail:live` and `test:auth:live` run one module's
- `bun run test:coverage` - run Bun coverage for the module-local suite
- `bun run test:http` - run the `Http` module test suite, including nested areas such as `Routing` and `Middleware`
- `bun run test:http:only` - run only the top-level `Http` module test directories, excluding nested sub-areas; if none exist yet, it exits with a notice
- `bun run test:routing` - run the routing-focused internal test suite
- `bun run test:middleware` - run the middleware-focused internal test suite

Per-module scripts also exist for focused runs, such as `test:system`, `test:container`, `test:config`, `test:logging`, and `test:hashing`. The module-local suites and the live tiers run their test files in parallel, each in a process of its own; the feature tier runs its files one after another.

These tests are used to validate internal framework behaviour during development.

> Coverage note: Bun's `All files` metric includes files loaded during the test run (excluding ignored paths), not every file in the repository.
> Files with no tests that are never imported yet will not appear in the report until they are exercised.

> Note: This testing setup is for **internal framework development only**.
> Userland application testing will be handled separately in the future.
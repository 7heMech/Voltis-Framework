# Voltis Documentation

Voltis is a full-stack TypeScript framework built on Bun. An app is a set of modules, each with MVC at its edge and domain-driven design inside, and a Vue 3 single-page application in front of it, in one repository and one language.

- **Modules, with no wiring.** Each feature is a module the app finds as it starts, and the container builds every class from its constructor's types, with no decorators and no reflection metadata.
- **PostgreSQL, typed end to end.** Tables declared once in TypeScript, a typed query builder, repositories with a unit of work, and transactions.
- **More than requests.** Events, background jobs with workers, retries and a schedule, mail, sessions, and sign-in with passwords, magic links and email verification.
- **One app, front to back.** Vue pages live in the module they belong to, and what a route answers with and what a form sends are type files both sides import. Server-rendered views are there for a page that needs no script.
- **Safe from the start.** Encrypted cookies, CSRF protection, security headers and a content security policy, a validated environment, and logs that hide secrets. A missing config file or a malformed setting stops the app at boot rather than failing quietly later.
- **Ready for AI coding agents.** A new app points an agent to rule files and these docs in `node_modules/voltis`, updated with each release.

This documentation covers how to use the framework, understand its architecture, and build applications with it. New to Voltis? Start with [Installation](./getting-started/installation.md) and the [Quick start](./getting-started/quick-start.md).

---

## Getting Started

- [Installation](./getting-started/installation.md) — what is needed, `bun create voltis` and what it sets up, its options, the editor, AI agents, and versions and upgrading
- [Quick start](./getting-started/quick-start.md) — from a new app's first run to a Vue page of your own, reading a route of your own, and the same page rendered on the server
- [Running your app](./getting-started/running-your-app.md) — developing with `bun run dev`, building and running in production, type-checking, containers and macOS, and an app without a front end
- [Project Structure](./getting-started/project-structure.md) — the userland tree: `modules/` with one folder per feature, `shared/` and what it holds, bootstrap and config, what a new app starts with (the `Welcome` module and the placeholder folders), the import aliases, and the example app as the reference
- [Building with AI agents](./getting-started/ai-agents.md) — what a new app's `AGENTS.md` and `CLAUDE.md` point to, the guidance in `node_modules/voltis/agents/`, how each tool picks it up, your app's own guidance, and what is coming

---

## Architecture

- [Overview](./architecture/overview.md) — how a Voltis app is laid out: the three ways in (HTTP, the console and queued jobs) and their kernels, the framework's modules and their `voltis/*` import paths, your app's modules on top, the order an app boots in, and development and production
- [Domain-driven design and MVC](./architecture/ddd-and-mvc.md) — the two ideas a Voltis app is built on, explained from the start: what MVC's model, view and controller are in Voltis, what domain-driven design is and what it costs, its building blocks and where each lives, a module as roughly a bounded context, one request through every layer, when a module needs no domain layer, and where each kind of code goes
- [Module Structure](./architecture/module-structure.md) — a module's layers (`Domain/`, `Application/`, `Infrastructure/`, `Interface/`), which layer may import which, tier 1 and tier 2 through the layers, aggregates belonging to a module, where contracts live and where they are bound, app-wide contracts, and the generators that write each file
- [Framework Conventions](./architecture/conventions.md) — the conventions a Voltis app follows, and which the framework relies on: files and exports, production builds, configuration, imports, layers, names, errors and spelling
- [Request Lifecycle](./architecture/request-lifecycle.md) — how a request travels from the socket through the middleware onion, the produces gate, the handler, and the three-layer exception pipeline, with the per-request DI scope around it
- [Dependency Injection](./architecture/dependency-injection.md) — what makes Voltis's DI unlike InversifyJS / tsyringe / NestJS, the AST-driven dependency map, the four resolution paths, and the mental model contributors need before touching anything in `Container/`
- [Framework Modules](./architecture/framework-modules.md) — the contributor-facing contract for framework-owned modules: the `register()` / `boot()` hooks, the `registerFramework*` verbs with explicit `typeName`, and how they differ from userland modules
- [Character encoding](./architecture/character-encoding.md) — why Voltis is UTF-8 end to end, what that guarantees for requests / responses / storage, the UTF-16 `.length` gotcha, and choosing a `LengthUnit` for length limits

---

## The Front End

- [Overview](./frontend/index.md) — Voltis's front end is Vue 3 in TypeScript, built with Vite: the statement of aim, where the browser's code lives, and how a Vue page reaches the browser
- [Choosing an approach](./frontend/choosing-an-approach.md) — a Vue SPA (the default), server-rendered views, both, no front end, or a front end of your own
- [Pages and routing](./frontend/pages-and-routing.md) — a page's route on each side, the pages file, the fallback route, not-found pages and page titles
- [Data and forms](./frontend/data-and-forms.md) — `/data` and `/action`, the types both sides share, a form and its `422` messages, `InputMatchesRequest`
- [The browser client](./frontend/client.md) — `voltis/client`: its methods, what it hands back and throws, the CSRF token and `csrfTokenPath`, a lost sign-in and an address that is not verified, how long a call waits, cancelling, a page of rows, and why it calls the app's own server only
- [What browser code may import](./frontend/browser-and-server-code.md) — the server files the browser reads, the build's and the type-check's guards, and the three tsconfig files
- [Assets and Vite](./frontend/assets-and-vite.md) — `vite.config.ts` and the `voltis()` plugin, `assets()`, development and a build, the content security policy, and deploying
- [Building with Vue](./frontend/building-with-vue.md) — what Voltis recommends for a Vue front end: where things live, thin pages, `v-html` and a visitor's HTML
- [Web analytics](./frontend/web-analytics.md) — analytics for your pages and the content security policy each needs, starting with Cloudflare's traffic analytics and Web Analytics
- [Not here yet](./frontend/not-here-yet.md) — what a front end may look for that is not built yet, and what to do today

---

## Views

- [Overview](./views/index.md) — server-rendered pages: a view, where views live, and the helpers a view has
- [Views and templates](./views/views-and-templates.md) — props, values, conditions and lists, placing one view in another, returning a layout, rendering outside a request, and the house style
- [Layouts and components](./views/layouts-and-components.md) — a layout around a page, components, and stacks
- [Keeping views simple](./views/keeping-views-simple.md) — what belongs in a view, and where the rest goes
- [Escaping](./views/escaping.md) — what each place in a template takes, URLs, data for a script, `attributes()`, SVG and MathML, and every refusal
- [Sanitising HTML](./views/sanitising-html.md) — `sanitise()`, sanitisation policies, images, players and uploads to a bucket, and the matching content security policy
- [Security](./views/security.md) — what is automatic, where escaping is the app's job, the content security policy and its nonce
- [Forms](./views/forms.md) — a form's round trip, the form helpers, the CSRF token, the redirect back, and forms that update or delete
- [Links and redirects](./views/links-and-redirects.md) — `route()` and `url()`, full URLs, `app.url`, and where a redirect goes
- [Error pages](./views/error-pages.md) — `errorViews`, an error view, `default`, and the built-in page
- [Errors](./views/errors.md) — the `ViewError` family, and the errors other modules raise for views

---

## Core Concepts

- [Routing](./core-concepts/routing.md)
    - [Advanced Routing](./core-concepts/advanced-routing.md)
    - [Named routes](./core-concepts/routing.md#named-routes) — `.name(...)`, group name prefixes, naming rules, and `request.routeIs(...)` introspection
- [URL generation](./core-concepts/url-generation.md) — building URLs from named routes, controller actions, and arbitrary paths (`route` / `action` / `to`), absolute vs relative, and the fluent `Uri`
- [Signed URLs](./core-concepts/signed-urls.md) — tamper-proof links (`signedRoute` / `temporarySignedRoute`), the `ValidateSignatureMiddleware` guard, and how it builds on the Encryption signing primitive
- [Redirects](./core-concepts/redirects.md) — `context.redirect.to` / `route` / `away` / `permanent` / `back`, the session-backed `with` / `withErrors` / `withInput`, and the `response.redirect(...)` primitive
- [Middleware](./core-concepts/middleware.md)
    - [Middleware Groups and Aliases](./core-concepts/middleware-groups.md)
    - [Middleware Parameters](./core-concepts/middleware-params.md)
- [Controllers](./core-concepts/controllers.md)
- [HTTP](./core-concepts/http/index.md) — the request/response layer: the `Context` that threads each request, the typed `HttpRequest`, and the `HttpResponse` builder, with the focused topics below hanging off them
    - [Request](./core-concepts/http/request.md) — the typed `context.request`: query/body/route-parameter accessors, content-negotiation reads, plus raw access to the underlying values
    - [Immutable request input](./core-concepts/http/immutable-input.md) — Voltis treats request input as a frozen, read-only record: read it, normalise inbound data with input transforms, carry computed data in the `context` state map (never by mutating the request), and the contrast with Express / Laravel
    - [Input transforms](./core-concepts/http/input-transforms.md) — kernel-declared normalisation of the parsed body before the handler: the built-in `TrimStrings` / `ConvertEmptyStringsToNull`, apply order, per-route / per-group `.withoutInputTransform(...)`, the `formData()` asymmetry, and writing your own
    - [Input expansion](./core-concepts/http/input-expansion.md) — bracket-notation keys (`user[name]`, `tags[]`) in form bodies and query strings expanded into nested objects / arrays, the expanded-vs-raw accessor split, `QueryValue`, the `http.bracketExpansion` limits, and the `400 malformed_input` contract
    - [The request URL](./core-concepts/http/url.md) — `request.url`: proxy-aware host / scheme / secure / port, positional path segments, `is(...)` pattern matching, and full-URL building
    - [Trusted proxies and forwarded headers](./core-concepts/http/trusted-proxies.md) — running behind a reverse proxy / load balancer: `request.clientIp()`, the `X-Forwarded-*` / RFC 7239 `Forwarded` trust gate, `X-Forwarded-Prefix` base path, `X-Real-IP`, the chain-length cap, and `config/http.ts`
    - [Trusted hosts](./core-concepts/http/trusted-hosts.md) — the host-allowlist firewall (Host-injection / open-redirect hardening): `trustedHosts`, the `400` rejection, and `request.trustedHost()` for guaranteed-validated absolute URLs
    - [Request size limits](./core-concepts/http/request-size-limits.md) — the request-body cap: `http.maxBodySize`, per-route / per-group `.maxBodySize(...)` overrides, the `ByteSize` helper, the `413` contract, the Bun transport ceiling, and the `http.jsonBody` limits on a JSON body's depth and number of values
    - [Response](./core-concepts/http/response.md) — the `context.response` builder: JSON / HTML / text / XML helpers, what `json()` refuses (a value that refers back to itself, a value written as nothing), status, headers, redirects, and empty responses
    - [Resources](./core-concepts/http/resources.md) — `Resource`: a whitelist of what one value looks like in a response, built by a synchronous `toJson()`; `make()` / `collection()` / `page()`, nesting, typing a resource to a named load so a forgotten load fails to compile, the resource errors, and `create:resource`
    - [Response streaming](./core-concepts/http/streaming.md) — `response.stream()`: sending the body while it is produced, backpressure, relaying upstream streams, the `request.signal` client-disconnect signal, and mid-stream failure semantics
    - [Server-sent events](./core-concepts/http/server-sent-events.md) — `response.eventStream()`: live event push to browser `EventSource` clients, event ids and `Last-Event-ID` reconnection, heartbeats, and the proxy-safe defaults
    - [Request body streaming](./core-concepts/http/request-body-streaming.md) — `request.bodyStream()`: reading the body chunk by chunk as it arrives, the one-shot consumption contract against the buffered accessors, per-chunk size-cap enforcement, and disconnect behaviour
    - [Cookies](./core-concepts/http/cookies.md) — secure-by-default cookies: encrypted / signed / plain modes, `request.cookie` / `response.cookie`, the `Cookie` builder and `hostOnly()`, the `__Host-` / `__Secure-` prefixes, and the session's own cookie
    - [Content Negotiation](./core-concepts/http/content-negotiation.md) — serving JSON / HTML / XML from one endpoint: `accepts` / `prefers` / `wantsJson`, the declarative `respondTo` responder, `.produces(...)` route gating, and negotiated error responses
    - [XML requests and responses](./core-concepts/http/xml.md) — `request.xml()` and `response.xml()`, the attribute / text conventions, and the security-hardened parser for untrusted XML
    - [Static files](./core-concepts/http/static-files.md) — `public/`, the one folder a browser can request files from: what is served and never served, the headers, and deploying it
    - [Context](./core-concepts/http/context.md) — the per-request object that threads the request/response pair, the session (`context.session`) and shared state through middleware and handlers
    - [Headers](./core-concepts/http/headers.md) — reading date headers via `request.tryDateHeader`, the auto-stamped `Date` response header, and setting `Last-Modified` / `Expires`
    - [Security response headers](./core-concepts/http/security-headers.md) — the secure-by-default hardening set (`nosniff`, `X-Frame-Options`, `Referrer-Policy`, `X-XSS-Protection`) stamped on every response, with opt-in HSTS / CSP / Permissions-Policy: the `http.securityHeaders` config block, per-route `.withoutSecurityHeaders()`, set-if-absent handler overrides, and the HSTS-behind-a-proxy walkthrough
    - [Caching and conditional requests](./core-concepts/http/caching.md) — `ETag`, `If-None-Match` / `If-Modified-Since` → `304` via `isNotModified()` / `notModified()`, the `CacheControl` directive builder, the private default, the shared-cache guard for responses that set a cookie or use the session, and caching pages at a CDN with `cdnCacheControl()`
    - [CORS](./core-concepts/http/cors.md) — first-party Cross-Origin Resource Sharing: preflight handling, response headers, per-route policy overrides, and a credentialed front end using the session
    - [The Vary header](./core-concepts/http/vary.md) — response-cache correctness: the accumulating `response.vary()` / `getVary()`, the `Accept` / `Origin` values content negotiation and CORS set automatically, the `*` wildcard, and the manual-`wantsJson()` gotcha
- [Exceptions](./core-concepts/exceptions.md)
    - [Domain and Application Exceptions](./core-concepts/domain-exceptions.md)
    - [Exception Handling](./core-concepts/exception-handling.md)
- [Modules](./core-concepts/modules.md)
- [The domain model](./core-concepts/domain-model.md) — `voltis/domain`: `Entity`, `AggregateRoot`, `ValueObject`, `DomainEvent` and `Identity` over the app's shared bases, the `create()` / `reconstitute()` convention, equality, entities inside a request, and the domain layer's own errors
- [The application layer](./core-concepts/application-layer.md) — `voltis/application`: the `Handler` and `Service` bases, the commit methods on every base that runs application work (`commit()`, `transactional()`, `discard()`, `afterCommit()`, `clear()`), working outside a request scope, DTOs, and testing a handler with no database
- [Service Container](./core-concepts/service-container.md)
- [Service Providers](./core-concepts/service-providers.md)
- [Facades & Helpers](./core-concepts/facades-and-helpers.md) — the built-in helper/facade surface (`config()`, `log()`, `Hash`, `Lockbox`, …), when to use one instead of constructor injection, `create:facade` for your own, and the two facade lifetimes: process-wide singleton and request-scoped

---

## Configuration

- [Overview](./config/index.md) — `env()`, `config()`, `app()`, and the `Module.config()` hook
- [Environment variables](./config/env.md) — `env.schema.ts`, `.env` precedence, coercion, validation
- [Module config hook](./config/config-module.md) — how modules contribute defaults to the global config tree
- [Loading sequence](./config/loading-sequence.md) — the six phases that assemble the config tree, and what each hook can read at each point

---

## Logging

- [Overview](./logging/index.md) — levels, channels, the `log()` helper, and the configuration file
- [Transports](./logging/transports.md) — console, file, rotating-file, null, and writing your own, which receives each record written and masked
- [Formatters](./logging/formatters.md) — pretty vs JSON, custom formatters
- [Processors](./logging/processors.md) — env, memory, request-id, user-id, introspection, timestamp
- [Hiding secrets](./logging/masking.md) — the `masking` block: field names hidden in every record, exactly or by a word they contain, the secrets hidden inside text, `ErrorLogDetails` beside it, and `asLogged()` for a custom transport
- [Request logging](./logging/request-logging.md) — the `RequestLoggingMiddleware`, the record it writes for each request, and leaving paths out of it

---

## Validation

- [Overview](./validation/index.md) — the `v` namespace, schema-first principles, the async pipeline, and a quick tour
- [Form Requests](./validation/form-requests.md) — the `RequestValidation` pattern, `schema()` / `messages()` / `attributes()` / `prepare()`, and controller integration
- [Schemas and fields](./validation/schemas-and-fields.md) — every field type, presence semantics, nested schemas, and arrays of objects (including the `v.array({})` shorthand)
- [Rules reference](./validation/rules.md) — complete list of every rule on every field type with default messages and async-or-not
- [Database rules](./validation/database-rules.md) — `.unique()` and `.exists()` against a column of a `table()` declaration: options, the value check, retired rows on a soft-delete table, and the duplicate-key race
- [Cross-field constraints](./validation/cross-field.md) — `v.ref(...)` for comparisons, `.when(...)` for conditionals, and `.refine(...)` as the last-resort escape hatch
- [Messages and errors](./validation/messages-and-errors.md) — custom messages, `:placeholder` substitution, the `ErrorBag` (flat and nested views), and bail mechanics
- [Custom rules](./validation/custom-rules.md) — defining rule classes, registering names, and DI-injected dependencies

---

## Hashing

- [Overview](./hashing/index.md) — the two surfaces (`Hash` for passwords, `Hasher` for general purpose) and how the module fits together
- [Configuration](./hashing/configuration.md) — `config/hashing.ts`, env vars, where each value is used, and the static-facade vs constructor-injection choice
- [Password hashing](./hashing/passwords.md) — the `Hash` facade in depth: `make`, `verify`, a password normalised to Unicode NFKC and the `normalise` option, `needsRehash`, `inspect`, `driver()`, and the transparent rehash-on-verify pattern
- [Drivers](./hashing/drivers.md) — the four built-in password drivers (Argon2id, bcrypt, scrypt, PBKDF2), choosing one, PHC wire formats, and the `HashDriver` contract
- [Pepper](./hashing/pepper.md) — application-wide HMAC-SHA512 pre-hash, rotation semantics, generating and storing the value, and why it sidesteps bcrypt's 72-byte truncation
- [Calibration](./hashing/calibration.md) — opt-in per-host Argon2id tuning, how the scaling loop converges, and when it fails loud
- [General-purpose hashing](./hashing/hasher.md) — the `Hasher` facade: digests + encodings, HMAC + timing-safe verify, HKDF key derivation, secure random, token generate/verify, BLAKE3 via `@noble/hashes`

---

## Encryption

- [Overview](./encryption/index.md) — the two surfaces (`Lockbox` static facade, `EncryptionManager` engine), the four drivers, and how the module fits together
- [Configuration](./encryption/configuration.md) — `APP_KEY`, `APP_PREVIOUS_KEYS`, `APP_CIPHER`, generating keys, `config/encryption.ts`, what gets validated at boot
- [The Lockbox facade](./encryption/lockbox.md) — every encrypt / decrypt / inspect / `tryDecrypt` method, the chainable selectors, the diagnostic API, test utilities
- [Signing](./encryption/signing.md) — value-preserving authentication: `sign` / `verify` / `tryVerify` for readable, tamper-evident tokens (the synchronous primitive behind signed cookies)
- [Additional Authenticated Data (AAD)](./encryption/aad.md) — context-binding, the symmetry rule, the stability rule, canonical patterns for rows / orders / files / users
- [Per-purpose keys](./encryption/purposes.md) — `forPurpose(...)`, HKDF-derived isolation, combining with AAD, picking purpose names
- [Key rotation](./encryption/key-rotation.md) — the rotation workflow, `usesCurrentKey`, re-encryption sweeps, recovering from `KeyNotFoundError`
- [Drivers and algorithms](./encryption/drivers.md) — AES-256-GCM (default), AES-128-GCM, ChaCha20-Poly1305, AES-256-CBC + HMAC (legacy), and custom drivers
- [Errors](./encryption/errors.md) — the full `EncryptionError` taxonomy, error codes, branching guidance, the catch-all handler pattern
- [Wire format](./encryption/wire-format.md) — envelope JSON spec, kid format, AAD construction, format-config rotation safety

---

## DateTime

- [Overview](./datetime/index.md) — the six immutable types, the `Clock` facade, and how the module fits together
- [The type model](./datetime/type-model.md) — decision rules for `Instant` / `LocalDate` / `LocalTime` / `LocalDateTime` / `ZonedDateTime` / `Duration`
- [Clock and testing](./datetime/clock-and-testing.md) — the static facade, three backends (`SystemClock`, `FrozenClock`, `OffsetClock`), DI injection, and freeze / travel / restore
- [Durations](./datetime/durations.md) — construction, arithmetic, structural-fields vs total-time conversion, ISO 8601 wire form
- [Timezones and DST](./datetime/timezones.md) — IANA zones, the default zone, the four disambiguation policies, transition queries
- [Formatting](./datetime/formatting.md) — `toIso()` precision, Voltis format tokens, locale handling, `toHumanRelative()` for "5 minutes ago" phrasing
- [HTTP-date headers](./datetime/http-dates.md) — `Instant.fromHttpDate` / `tryFromHttpDate` / `toHttpDate` for RFC 7231 `Date`, `Last-Modified`, `If-Modified-Since`, etc.
- [Validation integration](./datetime/validation.md) — `v.instant()` / `v.localDate()` / `v.localTime()` / `v.localDateTime()` / `v.zonedDateTime()` / `v.duration()` and the `{ format }` override
- [Configuration](./datetime/configuration.md) — `config/datetime.ts`, `config('app.timezone')` / `config('app.locale')`, and the "no hidden config" rule

---

## Console

- [Overview](./console/index.md) — the command-line channel: what it is, a first command, and the lifecycle from argv to exit code
- [Writing commands](./console/commands.md) — the `Command` base class, auto-discovery, constructor and `handle()` injection, exit codes, signal trapping, and `callCommand` from application code
- [Signatures](./console/signatures.md) — the typed `defineSignature` builder: arguments, array arguments, options, flags, shortcuts, the option grammar, and the naming rules enforced at declaration
- [Input and validation](./console/input-and-validation.md) — the typed `Input` view over parsed argv, `CommandValidation` on the shared schema engine, and non-fixing coercion
- [Output](./console/output.md) — `ConsoleIo` write verbs, verbosity and `--quiet` gating, colour modes, tables, boxes, spinners, progress bars, task lists, and the degradation contract
- [Prompts](./console/prompts.md) — `ask` / `secret` / `confirm` / `suggest` / `choice`, non-interactive semantics, Ctrl+C cancellation (exit 130), and auto-prompting for missing arguments
- [Exception handling](./console/exception-handling.md) — the three-layer console exception chain, per-command handlers, kernel mappings, and the default handler's exit-code contract
- [Configuration](./console/configuration.md) — `config/console.ts`, the `CONSOLE_*` env vars, the userland `ConsoleKernel` fields, and the global flags
- [Generators](./console/generators.md) — `create:command` / `create:controller` / `create:facade` / `create:middleware` / `create:request` / `create:table` / `create:repository` / `create:resource`: what each writes and prints, every refusal, and writing your own on the `Generator` base
- [Key management](./console/key-management.md) — `key:generate` / `key:rotate` and the atomic, line-preserving `.env` editor behind them
- [`voltis dev`](./console/dev.md) — the command to develop with: what restarts the server, the Vite development server beside it, the browser's reload, stopping, one `dev` per app, and containers and macOS
- [Serve and production](./console/serve-and-production.md) — `voltis serve`, the bootless vs application dispatch tiers, argv-aware production bundles, and boot-log suppression
- [Detached server management](./console/detached-server.md) — `server:start` / `server:stop` / `server:status` / `server:restart`: the HTTP server as a managed background process, the pid/status instance files, crash visibility, and the single-instance guard

---

## Database

**Start here**

- [Overview](./database/index.md) — the SQL foundation and how the module fits together: the three access surfaces (`DB`, `db()`, injected `DatabaseConnection`), direct SQL with bound parameters, the typed query builder, the ORM and its unit of work, and transactions
- [Configuration](./database/configuration.md) — `config/database.ts` annotated, the `DB_*` env vars, required keys, the explicit no-database state, URL vs discrete targets, the `orm` settings, and everything validated at boot

**Running SQL**

- [Running queries](./database/running-queries.md) — the query verbs on all three surfaces, named and positional parameters, count semantics, `…Returning`, `statement()`, the table-taking overloads that open the query builder, and the `unsafeRaw` last resort
- [Tagged templates](./database/tagged-templates.md) — the `sql` tag: every interpolation a bound parameter, `identifier()` for dynamic names, the lazy single-flight handle, and fragment composition
- [Values and types](./database/values-and-types.md) — the honest value domain, the pinned Postgres type map (`int8` and `numeric` arrive as strings), typing rows, and the UTF-8 contract
- [Transactions](./database/transactions.md) — the callback API (`db().transaction`), ambient participation and how repositories and their commits take part, options up to serialisable, savepoints, hooks, automatic deadlock/serialisation retry, and the manual escape hatch with its leak net
- [Batch statements](./database/batch.md) — `db().batch([...])`: a list of bound single statements as the safe stacked-script replacement, atomic by default, with per-statement results

**Connections**

- [Connections](./database/connections.md) — entry → sides → pools → sessions, named connections, lazy construction, session establishment and settings, and credential redaction
- [Read/write splitting](./database/read-write-splitting.md) — declaring sides, replica fan-out, the routing priority, pinned views, and sticky read-your-writes
- [Pooling](./database/pooling.md) — the pool model and its settings, the acquire flow and checkout healing, the reaper, `stats()`, and the graceful shutdown drain
- [Monitoring](./database/monitoring.md) — the boot health check and its modes, the serve startup box, the production plaintext warning, slow-query logging, the transaction and unit-of-work signals, statement annotations, and the `Database` channel
- [TLS](./database/tls.md) — the `sslmode` ladder from `require` to `verify-full`, certificate material, mutual TLS, and URL precedence

**Typed data access**

- [Schema](./database/schema/index.md) — `table()` declarations as the typed source of truth: declaring tables, their options and their row shapes, column types, keys and relations, constraints and indexes, generated and identity columns, schema files and `create:table`, and `schema:validate` — its own set of pages with their own index
- [Migrations](./database/migrations.md) — the basic support the MVP ships, until full migrations land after it: plain PostgreSQL files in `database/migrations/` that `db:migrate` runs once on each database and records, and deploying a release with them
- [Query builder](./database/query-builder/index.md) — typed statements over the Schema section's `table()` declarations: reading, composing, expressions and operators, writing, upserts and merge, locking, streaming, chunking, pagination (the options forms and the request forms), the soft-delete read filter, encrypted columns, and inspecting what a builder compiles to — its own set of pages with their own index
- [ORM](./database/orm/index.md) — repositories and the unit of work over the same declarations: table repositories handing out tracked rows (tier 1), aggregate repositories mapping rows to domain objects and back (tier 2), relations, staging and `commit()`, the `softDeletes` / `timestamps` / `versionColumn` table options, upserts, working at scale, and request-owned objects — its own set of pages with their own index, starting with a guided walk through building a module

**Reference**

- [Errors](./database/errors.md) — the `DatabaseError` family grouped by lifecycle — boot, connection, query, query-builder, streaming and pagination, transaction, unit of work and repository — stable codes, literal messages, the catch-all handler pattern, and the redaction guarantees

---

## Events

- [Overview](./events/index.md) — what the module is, the kinds of event (application, domain and framework), the ways one reaches its listeners, and a quick tour across two modules.
- [Events and listeners](./events/events-and-listeners.md) — defining an application event, listener classes and closures, `listen()`, the order listeners run in, and listening to a base class.
- [Registering](./events/registering.md) — a module's `events()` hook, when it runs, why the listeners are then fixed, and what the boot checks.
- [Dispatching](./events/dispatching.md) — `this.dispatch()`, `EventDispatcher` and the `Events` facade: what they guarantee, failures, `hasListeners()`, framework events, refusals and the depth limit.
- [Subscribers](./events/subscribers.md) — one class handling several events with shared dependencies.
- [Domain events](./events/domain-events.md) — recording one, its release at commit, `getAggregateId()`, and what withholds a release.
- [Publishing](./events/publishing.md) — how modules react to each other: `publish()`, `from()`, publishers and the naming rule.
- [Events after a commit](./events/events-after-a-commit.md) — `commit({ events })` and `transactional(work, { events })`: arrays and functions, the hook order, rollbacks and failures.
- [Framework events](./events/framework-events.md) — every event the framework dispatches, the session's, the mail's and auth's, with a line on each and a link to its module's page.
- [Where deliveries run](./events/where-deliveries-run.md) — the scope a listener gets, what an event should carry, work that outlives its request, listeners that commit, boot and shutdown.
- [Testing](./events/testing.md) — what an aggregate recorded, handlers with nothing booted, listeners, and a whole flow through a booted app.
- [Errors](./events/errors.md) — the `EventsError` family, every refusal, and names in production builds.

---

## Sessions

- [Overview](./session/index.md) — what a session is in Voltis, the main calls at a glance, a quick tour, the session inside and outside a request, the guarantees, and what is not built yet.
- [Using the session](./session/using-the-session.md) — `context.session`: reading and writing values, the first write that stores a session, what a value may hold, and when the session closes.
- [Session schemas](./session/schemas.md) — `SessionSchema.define()`, typed keys and stored keys, `storedAs`, where schemas live, and changing a value's shape across a deploy with `former()`.
- [Flash data and redirects](./session/flash-data-and-redirects.md) — `flash()`, `reflash()` and `keep()`, flashed errors and input, the redirect helpers, and a form round trip.
- [Users and devices](./session/users-and-devices.md) — a session's id, user, instants and device, `regenerate()`, a "your devices" page, and the user-binding primitives the Auth module builds on.
- [Managing sessions](./session/managing-sessions.md) — `SessionManager` outside a request: listing a user's sessions, revoking, the transaction rule, and pruning.
- [Storage and saving](./session/storage-and-saving.md) — the table, the one save per request, the merge by key, fenced writes, the activity write, and when a save does not happen.
- [Concurrency and the lock](./session/concurrency-and-the-lock.md) — `SessionLockMiddleware`: when a route needs it, the wait, the `503`, and the lease.
- [Security](./session/security.md) — the ID and its hash, session fixation, expiry, the cookie and a `__Host-` name, caching, CSRF in brief, and what the session does not do.
- [CSRF protection](./session/csrf.md) — `VerifyCsrfTokenMiddleware`: which requests are checked, where a request came from, the token and how a page gets it, the refusals, routes a script calls, and finding why requests are refused.
- [Session events](./session/events.md) — the session's framework events, their fields, when they are dispatched, and listening to them.
- [Configuration](./session/configuration.md) — `config/session.ts` annotated, turning sessions off, and everything the boot checks.
- [Commands and pruning](./session/commands-and-pruning.md) — `session:install-table`, `session:prune`, `session:revoke` and the scheduled prune.
- [Testing](./session/testing.md) — keeping the session at the edge, testing a listener of a session event, and a whole flow through a booted app.
- [Errors](./session/errors.md) — the `SessionError` family, every code, and the errors other modules raise for sessions.

---

## Authentication

- [Overview](./auth/index.md) — what the Auth module gives an app, `context.auth` and `Auth`, the guarantees, what is not here yet, and the reading order.
- [Quick start](./auth/quick-start.md) — from a new app to signed-in users, and a page of your own that needs one.
- [Setting up](./auth/setting-up.md) — `config/auth.ts`, `Auth.configure()`, the middleware groups, installing the tables, `Auth.installationStatus()`, what the server checks as it starts, and pruning.
- [The starter kit](./auth/starter-kit.md) — the Users module a new app holds: its pages, routes, requests, mail and client, and making it your own.
- [Protecting routes](./auth/protecting-routes.md) — the web and auth groups, `context.user`, a guest's answer, guest-only, verified-only and admin-only routes, and Vue pages.
- [The users table](./auth/the-users-table.md) — `userColumns()`, the `AuthTypes` block, what `Auth.configure()` checks, soft deletes, columns of your own, and the user auth hands out.
- [Signing in and out](./auth/signing-in-and-out.md) — `authenticate()`, a failed sign-in, `establishSession()`, signing out, the page asked for, and why a session was signed out.
- [Creating and deleting users](./auth/creating-and-deleting-users.md) — `Auth.createUser()`, sign-up, an account made for someone else, `Auth.deleteUser()`, removing a user from an app, and the finders.
- [Passwords](./auth/passwords.md) — reset links, first-password links, changing a password, and setting or checking one from your own code.
- [Magic links](./auth/magic-links.md) — another way to sign in, sent only to a verified address.
- [Email verification](./auth/email-verification.md) — the typed code, sending and checking it, its states, and when to ask for a verified address.
- [Changing an email address](./auth/changing-an-email-address.md) — the person's own change and its code, the change that waits, and an admin's change.
- [Auth mail](./auth/auth-mail.md) — your own mail classes for auth's emails, and how each is sent.
- [Signing in as another user](./auth/signing-in-as-another-user.md) — the rule, read-only mode, what is refused, and how it ends.
- [Streams and signed-in users](./auth/streams.md) — a stream that ends with its session, and the recheck.
- [Auth and transactions](./auth/auth-and-transactions.md) — every call against the transactions around it, and work its request did not await.
- [Events](./auth/events.md) — every auth event, its fields, and listening to them.
- [Configuration](./auth/configuration.md) — `config/auth.ts` annotated, and the checks and warnings as the server starts.
- [Errors](./auth/errors.md) — the auth exceptions and errors, with their codes and answers.
- [Security](./auth/security.md) — what the module guarantees, what stays yours to do, and the risks it accepts.
- [Going to production](./auth/going-to-production.md) — the checklist for an app that signs users in.
- [Recipes](./auth/recipes.md) — hiding whether an address has an account, repeated failed sign-ins, a robot check, and a public page cached at a CDN.
- [Server-rendered sign-in pages](./auth/server-rendered-pages.md) — sign-in, sign-up and reset as views.
- [Testing](./auth/testing.md) — testing code that uses auth, today.
- [Not here yet](./auth/not-here-yet.md) — what a reader may expect that is not built yet, with what to do today.

---

## Security

- [Staying secure](./security/staying-secure.md) — quick tips for keeping a Voltis app secure: before you deploy, requests and forms, sessions, users and sign-in, output and errors, and data and logs.
- The security pages of each section: [Authentication — Security](./auth/security.md), [Sessions — Security](./session/security.md), [CSRF protection](./session/csrf.md), [Security headers](./core-concepts/http/security-headers.md), [Escaping](./views/escaping.md) and [Sanitising HTML](./views/sanitising-html.md).

---

## Jobs and Queues

- [Overview](./queue/index.md) — what a job and a queue are, the `sync` and `database` drivers, the guarantees at a glance, a quick tour, the commands, and what is not built yet.
- [Jobs](./queue/jobs.md) — writing a job class: the payload, `this.context`, constructor and `handle()` injection, the class statics, and class names across modules.
- [Queueing](./queue/queueing.md) — `this.queue()`, the `Queue` facade and the `queue()` helper, the options and where they come from, what a payload may hold, and queueing inside transactions.
- [Connections and drivers](./queue/connections-and-drivers.md) — `config/queue.ts` annotated, the `sync` driver, the `database` driver, and `queue:install-tables` with the SQL it runs.
- [Workers](./queue/workers.md) — `queue:work`: how a worker picks and runs jobs, leases, timeouts, the drain, recycling, `--check`, entry files, and logs.
- [The supervisor](./queue/supervisor.md) — `queue:start`, `queue:stop`, `queue:restart` and `queue:status`: workers in the background, restarts, and the instance files.
- [Failures and retries](./queue/failures-and-retries.md) — the job channel's exception chain, backoff, `failed()`, a lost worker and `onLeaseLost`, and `runOnce`.
- [Inspecting the queue](./queue/inspecting-the-queue.md) — the queue's tables as a history, `queue:failed`, `queue:retry`, `queue:stats`, and how long finished and failed jobs are kept.
- [Scheduling](./queue/scheduling.md) — the `schedule()` hook and its builder, time zones and daylight saving, missed runs, and one job per run across workers.
- [Where jobs run](./queue/where-jobs-run.md) — a job's request scope and unit of work, reads from the primary, request-owned objects, and sync jobs inside their caller.
- [Running in production](./queue/production.md) — process managers or the supervisor, grace periods, connection capacity, deploys, and database outages.
- [Testing](./queue/testing.md) — testing jobs, queued listeners and the code that queues them.
- [Errors](./queue/errors.md) — the `JobError` and `QueueError` families, every refusal, and the errors other modules raise for queued work.

---

## Mail

- [Overview](./mail/index.md) — what the Mail module does, a quick tour, the two mailers and sending through any provider over SMTP, and what is not here yet.
- [Sending mail](./mail/sending-mail.md) — `Mail.to(...).send()`: an inline mail and a mail class, recipients, what a send resolves with and throws, another mailer, `MailManager` and the `Mail` facade.
- [Mail classes](./mail/mail-classes.md) — writing a mail class: props, the HTML and plain-text bodies, the `text` tag, the sender, headers, link helpers and dependencies.
- [Mail views](./mail/mail-views.md) — the HTML body: layouts and components, links that work in an inbox, `styles()`, and images linked or embedded.
- [Designing an email](./mail/designing-an-email.md) — what mail clients support, a worked layout, buttons and images, and the habits that keep an email readable.
- [Attachments and images](./mail/attachments-and-images.md) — `attachments()`, files from a path or from bytes, `embed()`, the application root and symbolic links, and files across hosts.
- [Queueing mail](./mail/queueing-mail.md) — `queue()`, its options and where they come from, which queue mail goes on, retries and refusals, and a mail whose outcome is not known.
- [Mail and transactions](./mail/mail-and-transactions.md) — why a `send()` inside a transaction is refused, `queue()` and sending after the commit, case by case.
- [Mail events](./mail/events.md) — `MailSentEvent` and `MailFailedEvent`: what each carries, why a mail failed, and when each is dispatched.
- [The mail history](./mail/mail-history.md) — the record of what was sent, `mail:install-table`, pruning and `mail:prune`.
- [Previewing mail](./mail/previewing-mail.md) — `preview()`: building a mail without sending it, and showing it on a page of the app's own.
- [Configuration](./mail/configuration.md) — `config/mail.ts` annotated, the `smtp` and `log` mailers, a provider's SMTP details, pooled connections, and the `MAIL_*` variables.
- [Going to production](./mail/going-to-production.md) — the checklist before real mail goes out: a provider, the sending domain's DNS records, retries, workers and the files they need.
- [Testing](./mail/testing.md) — testing code that sends mail with `preview()` and the `log` mailer.
- [Errors](./mail/errors.md) — the `MailError` family, every code and reason, and the errors other modules raise for mail.

---

## Pagination

- [Overview](./pagination/index.md) — one envelope and one request contract for every paginated source: the request forms of the query builder's terminals, the page classes, the links, and where the walk itself lives
- [Paginating requests](./pagination/paginating-requests.md) — `paginate(context.request)` and `paginateByOffset(context.request)`: the parameters read, the per-call options, the `422` and `400` contracts, two paginators on one page, signed listings, and reading a request yourself
- [The JSON envelope](./pagination/json-envelope.md) — the exact `{ data, meta, links }` wire shape for both forms, what a client may rely on, a Vue 3 composable over it, and the errors a client sees
- [Page objects](./pagination/page-objects.md) — `Page`, `OffsetPage`, `LinkedPage`, `LinkedOffsetPage`: fields, derived facts, invariants, `through()`, `url(n)` / `urlRange()`, and building a page of your own
- [Links and URLs](./pagination/links-and-urls.md) — how a link is built from the request, the `links` options and their refusals, and why `app.url` plays no part
- [Configuration](./pagination/configuration.md) — `config/pagination.ts` annotated: `cursor`, `defaultSize`, `maxSize`, `maxLinkWindow`, and everything validated at boot
- [Errors](./pagination/errors.md) — the `PaginationError` family, `InvalidCursorException`, the `422` shape, and the cursor errors that stay in Database

---

## Utilities

- [Result](./utilities/result.md) — Rust-inspired `Result<OkType, ErrorType>` for functions where failure is part of the API surface (opt-in, complements the exception system)
- [ByteSize](./utilities/byte-size.md) — IEC binary units to plain byte counts (`ByteSize.mebibytes(16)` → `16777216`) for size settings like `http.maxBodySize`, plus the `isPositiveByteCount()` predicate
- [StringLeafWalker](./utilities/string-leaf-walker.md) — applies a per-leaf function to every string in a nested plain-object / array structure (`StringLeafWalker.walk(value, (leaf, key, path) => …)`), with each string's key and path; prototype-pollution safe, skips File / Date, the primitive behind the built-in input transforms
- [BracketKeyExpander](./utilities/bracket-key-expander.md) — expands flat bracket-notation keys (`user[name]`, `tags[]`) into nested objects / arrays (`BracketKeyExpander.expand(entries)`); prototype-pollution safe, dense index-ordered arrays, two DoS limits, the engine behind HTTP input expansion
- [PromiseSettlement](./utilities/promise-settlement.md) — bounded waiting on a promise (`settledWithin` / `fulfilledWithin`) with leak-free timers, an explicit choice of what a rejection means, and fail-loud window validation
- [PrototypeSafeJson](./utilities/prototype-safe-json.md) — the one answer to JSON prototype pollution: `parse()` for untrusted text, `sanitise()` for already-parsed structures; own `__proto__` / `constructor.prototype` keys rejected loudly or stripped, the guard behind the database's json / jsonb reads and every request's parsed input
- [PlainDataCodec](./utilities/plain-data-codec.md) — the boundary data crosses into a JSON store and back: `encode()` refuses, naming where and why, anything a store could not hold or would change, `decode()` rebuilds it prototype-safely, and a module's own classes travel or are refused through a `PlainDataExtension`; the rules job payloads, queued events and session values share

---

## Testing

- [Testing your app](./testing/index.md) — what an app can test today with Bun's test runner, and the testing tools planned for an app's own tests after the MVP (a harness, fakes, factories, signed-in users): *Not yet implemented*

---

## Deployment

- [Production builds](./deployment/production-builds.md) — `voltis compile`, `voltis build`, the compiled class registry, and dev vs prod differences
- [HTTPS and TLS](./deployment/https-and-tls.md) — serving the app over HTTPS from behind nginx, a load balancer or Cloudflare (a Cloudflare Tunnel or Full (strict)), and the trusted-proxy settings each needs
- [Config and env in production](./deployment/config-and-env-in-production.md) — what files must be deployed alongside `dist/`, how `.env` is loaded, deployment checklist

---

## System

- [Application boot](./system/application-boot.md) — the full ordered walkthrough from `new Application()` to a server accepting traffic: the constructor, `boot()`, the system-kernel module and container assembly, and `run()`
- [Kernels](./system/kernels.md) — userland kernel definitions (`HttpKernel`, `JobKernel`, `ConsoleKernel`), the `kernels` constructor option on `App`, and how userland declarations flow into the runtime kernels at boot
- [Graceful shutdown](./system/shutdown.md) — the full teardown lifecycle: the six-step sequence, the stream-aware HTTP drain, the two tuning settings and their watchdog, module `shutdown()` hooks, `app.onShutdown()` callbacks, progress observers, exit codes, and embedded use
- [Uncaught failures](./system/uncaught-failures.md) — what escapes every exception handler: an uncaught exception ends the process gracefully with exit `1`, an unhandled rejection is logged under `app.unhandledRejections`, the stderr line when no log transport wrote a failure, and `app.onTerminationRequest()` for a long-running command

---

## Servers

- [HTTP server](./servers/http.md) — the Bun HTTP runtime, `app.hostname` / `app.port` configuration, and today's single-process deployment model. WebSocket and cluster docs will live here as those runtimes ship.

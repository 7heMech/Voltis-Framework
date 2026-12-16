# Config and env in production

When you deploy a `voltis build` bundle, your config files and environment variables work the same way they do in development — but only if they are in the right place. This page is explicit about what must be present on your server and why.

> **Running the app from its source instead?** A bundle is the recommended way, but a server can also run the source by hand. Then the app's whole root ships, config included, and it can run from any path, since nothing is embedded at build time. What it needs is on [Running your app — Running the source instead](../getting-started/running-your-app.md#running-the-source-instead). The checklist below applies to it as well, apart from the items marked for a bundle.

---

## The short answer

**Config files (`config/*.ts` and `env.schema.ts`) are NOT bundled into `dist/`.**

They remain on disk and are loaded at runtime using the same mechanism as development. You must deploy them alongside your bundle.

Here is what your production server needs:

```tree
/your-app/
  dist/
    main.compiled.js      ← the bundle you run
  config/                 ← deploy EVERY file, exactly as your app ships them
    app.ts
    auth.ts
    console.ts
    cors.ts
    database.ts
    datetime.ts
    encryption.ts
    hashing.ts
    http.ts
    logging.ts
    mail.ts
    pagination.ts
    queue.ts
    session.ts
    validation.ts
  env.schema.ts           ← required
  .env                    ← required (or set the vars via your environment)
  public/                 ← the files the server serves, the front-end build in public/build/ among them
```

> **Every config file is required — none are optional.** Voltis treats the `config/` directory as part of your application's contract: deploy all of it, and never delete a file because you "aren't using that feature". A missing config file is a deployment error, not a supported lighter-weight mode. The framework enforces this uniformly — a missing `config/app.ts`, `config/console.ts`, `config/cors.ts`, `config/database.ts`, `config/datetime.ts`, `config/encryption.ts`, `config/hashing.ts`, `config/http.ts`, `config/logging.ts`, `config/mail.ts`, `config/pagination.ts`, `config/queue.ts`, `config/session.ts`, or `config/validation.ts` **fails the boot** with a clear `*ConfigMissingError` rather than starting half-configured.

**`dist/`** is what `voltis build` produces, with **`public/build/`** beside it for an app that has a front end (a `vite.config.ts` in its root). Everything else stays in your application root, exactly where it is in development.

---

## Why config is not bundled

Bundling config into `dist/` is a planned improvement. Today, config files are loaded at runtime so they remain editable without a rebuild — the same model Laravel and other server frameworks use.

> **Planned:** A future release will add an option to embed `config/*.ts` directly into the bundle, so the entire app becomes a single deployable artefact with no external file dependencies. See the [config bundling plan](#future-embedded-config) at the end of this page.

---

## How the bundle finds your config files

When you run `voltis build`, the absolute path to your application root is **embedded** into `dist/main.compiled.js` as the `applicationBasePath`. At boot, the framework loads `config/*.ts` and `env.schema.ts` from that path.

This means:

- The **path must still exist on the server** — at the same absolute location used when the build ran.
- If you build on machine A and deploy to machine B at a different path (e.g. `/home/app` instead of `/Users/luke/Projects/myapp`), config loading will fail.

**The recommended deployment pattern** is to build and run from a consistent path, such as `/app` on a Docker container or a fixed deployment directory on a bare-metal server.

### Example: Docker deployment

```dockerfile
FROM oven/bun:1.4
WORKDIR /app

# Copy source tree (config, env.schema.ts, main.ts, modules, etc.)
COPY . .

# Install the dependencies: the build needs the development ones too
RUN bun install

# Build — embeds /app as applicationBasePath
RUN bun voltis build --minify

# Listen beyond the container: a new app listens on 127.0.0.1, which answers only inside it
ENV APP_HOSTNAME=0.0.0.0
EXPOSE 3000

# Production start
CMD ["bun", "dist/main.compiled.js"]
```

The bundle is built **inside the container** so the embedded `applicationBasePath` is `/app`, which also exists at runtime. Config and `env.schema.ts` are in `/app` where the bundle expects them. The image is on the Bun 1.4 line, which this version of Voltis supports ([The Bun version](../getting-started/running-your-app.md#the-bun-version)), and `APP_HOSTNAME=0.0.0.0` lets the server be reached from outside the container, on the port `APP_PORT` names (`3000` in a new app).

### What your config files import

A config file is TypeScript the bundle loads from disk, so its imports are resolved on the server, not from the bundle:

- **The framework** (`voltis/config` and the like) is found in `node_modules/`, so the app's dependencies are installed there: `bun install --production`.
- **An `@` alias** is mapped by `tsconfig.json`, so that file is there too.
- **A file of the app** a config file imports is there as well. The starter kit's `config/auth.ts` imports its page paths from `modules/Users/`.

A server missing one of these stops as it boots, naming the import it could not find. [Production builds](./production-builds.md#what-the-server-needs-beside-the-bundle) lists everything a bundle needs beside it.

---

## Environment variables (`.env` files)

Voltis reads environment variables from `Bun.env`. Bun automatically loads `.env` files from the **current working directory** when the process starts.

**For production, set env vars in your process manager** rather than shipping a `.env` file:

- Docker: `ENV` instructions or `--env-file` flag.
- systemd: `EnvironmentFile=` or `Environment=` directives.
- Kubernetes: ConfigMaps and Secrets mounted as env vars.
- PM2, Heroku, Railway, Fly.io: their native env var mechanisms.

If you do use a `.env` file on the server, it must be in the **working directory** from which you start the bundle. Starting with `bun dist/main.compiled.js` from `/app` loads `/app/.env`. Starting from `/tmp` loads `/tmp/.env` (or nothing).

### Never commit secrets

`.env` is gitignored by default. `.env.example` is committed as a template with safe placeholder values. Keep secrets in your deployment environment, not in source control.

---

## What happens if config or env is missing

### Missing `env.schema.ts`

If `env.schema.ts` is absent at the embedded `applicationBasePath`, the framework treats validation as skipped — no schema means no validated env. Variables are still available via `Bun.env`, but the validated snapshot will be empty and any `config()` call that reads `env.*` will return `undefined`. Boot may fail if required config values cannot be resolved.

### Missing config files

A missing config file is a **deployment error to fix**, never a supported mode — and the framework treats it as one. Every required config file is validated at boot, and an absent one **fails the boot loudly** with a specific `*ConfigMissingError` that names the missing file and how to restore it. The server never starts half-configured, and it never silently falls back to a default you did not choose.

| Missing file | Error thrown at boot |
|---|---|
| `config/app.ts` | `AppConfigMissingError` |
| `config/auth.ts` | `AuthConfigMissingError` |
| `config/console.ts` | `ConsoleConfigMissingError` |
| `config/cors.ts` | `CorsConfigMissingError` |
| `config/database.ts` | `DatabaseConfigMissingError` |
| `config/datetime.ts` | `DateTimeConfigMissingError` |
| `config/encryption.ts` | `EncryptionConfigMissingError` |
| `config/hashing.ts` | `HashingConfigMissingError` |
| `config/http.ts` | `HttpConfigMissingError` |
| `config/logging.ts` | `LoggingConfigMissingError` |
| `config/mail.ts` | `MailConfigMissingError` |
| `config/pagination.ts` | `PaginationConfigMissingError` |
| `config/queue.ts` | `QueueConfigMissingError` |
| `config/session.ts` | `SessionConfigMissingError` |
| `config/validation.ts` | `ValidationConfigMissingError` |

This is uniform: every required config file — `config/app.ts` included — fails the boot the moment it is missing, and none fall back to a built-in default. An empty or absent `config/` directory does not start a half-configured server; it stops at the first missing file with the matching error above. Ship all of `config/` and treat each file as mandatory.

The same posture applies at the **value** level where a key is load-bearing:

- A `config/http.ts` that is present but whose required `maxBodySize` is missing or malformed fails the boot with `InvalidBodySizeLimitError` — the server never starts on a request-body cap you did not choose. See [Request size limits](../core-concepts/http/request-size-limits.md).
- A `config/app.ts` whose `app.url` is absent, or is a non-empty value that is not a valid absolute `http(s)` URL, fails the boot with `InvalidApplicationUrlError` — so a typo'd base is caught at boot, not on the first redirect or signed-URL request. Set `app.url` to your public URL, or to `""` to explicitly opt out of absolute URL generation (an app that never builds absolute links); building an absolute URL while opted out then fails loud at the call. See [URL generation](../core-concepts/url-generation.md).
- A `config/http.ts` whose optional `securityHeaders` block carries a malformed value — a misspelled enum token, a non-safe-integer HSTS `maxAgeSeconds`, or a policy string with header-unsafe characters — fails the boot with `InvalidSecurityHeadersConfigError`; the server never starts silently unhardened. See [Security response headers](../core-concepts/http/security-headers.md).
- A `config/pagination.ts` that is present but whose `cursor` names no cursor protection, whose `defaultSize`, `maxSize` or `maxLinkWindow` is not a positive whole number, or whose `defaultSize` exceeds `maxSize` fails the boot with `PaginationConfigInvalidError` — every paged request is sized, and every page-link window bounded, by values you chose, never by a stand-in.
- A `config/mail.ts` that is present but wrong — a `default` naming no mailer, an unknown driver, a port outside 1 to 65535, a password with no username, an `encryption` that is not `'starttls'`, `'tls'` or `'none'`, a timeout with months or years in it or longer than a timer can run, a `from` that is not an address, a `queue` or `history` value outside its domain, or a history table name that is not a plain identifier — fails the boot with `MailConfigInvalidError`, naming the exact key and never repeating a value. A `MAIL_*` variable set to an empty value fails earlier, when the environment is validated, since the shipped `env.schema.ts` refuses one. See [Mail — Configuration](../mail/configuration.md).
- A `config/auth.ts` that is present but wrong — a page that is not a path inside the app, an expiry, a gap or a limit that is not a fixed length of time above zero, a count of tries that is not a whole number above zero, a table name that is not a plain identifier, a mail queue named `voltis`, or a queue connection `config/queue.ts` does not declare — fails the boot with `AuthConfigInvalidError`, naming the exact key and never repeating a value. An app whose web group loads the signed-in user and that never calls `Auth.configure()` stops as the server starts, with `AuthNotConfiguredError` naming the call to add; so does an app whose auth mail carries links while `app.url` is empty, and one that names an auth mail class the container cannot build ([Authentication — What the server checks as it starts](../auth/setting-up.md#what-the-server-checks-as-it-starts)).
- A `config/queue.ts` that is present but wrong — an unknown driver, a `default` naming no connection, a table name that is not a plain identifier, a duration with months or years in it or outside its domain, or a default connection on the `database` driver naming a connection `config/database.ts` does not declare — fails the boot with `QueueConfigInvalidError`, naming the exact key.
- A `config/database.ts` that is present but structurally wrong — an unknown driver, a `default` naming no configured connection, a malformed `ssl` block, a pool number outside its honest domain, a `logging` / `transactions` / `annotations` / `streaming` block carrying a value outside its domain, an `orm` block whose `trackedObjectWarningThreshold` is neither a positive whole number nor `null` or whose `warnUnstagedChangesInProduction` is not a boolean, or a connection URL that cannot resolve — fails the boot with `DatabaseConfigInvalidError` (or the driver's own resolution error). Shape is code and always loud; whether an unreachable database aborts the boot is the separate `database.bootCheck` policy (`"off"` \| `"warn"` \| `"require"`).

- A `config/session.ts` that is present but wrong — a duration with months or years in it or outside its domain, a table or cookie name that is not a plain name, `sameSite: 'none'`, a `__Host-` cookie name that would be sent without `Secure`, or a database or prune queue connection the other config files do not declare — fails the boot with `SessionConfigInvalidError`, naming the exact key. So does turning cookie encryption off, or excepting the session's cookie from it, while sessions are on: the session's cookie is never sent plain. See [Sessions — Configuration](../session/configuration.md#what-the-boot-checks).
- A `config/validation.ts` whose optional `maxStringLength` is present but not a whole number of at least 1 fails the boot with `ValidationConfigInvalidError` naming the key — the server never starts with a string ceiling that refuses every value, or none. See [Schemas and fields — framework-level string ceiling](../validation/schemas-and-fields.md#framework-level-string-ceiling).

### Clear sign something is wrong

If boot stops with a `*ConfigMissingError` — for example `AppConfigMissingError` naming `config/app.ts` — on a server that worked fine in development, the named `config/*.ts` file (or `env.schema.ts`) is almost certainly not being found at `applicationBasePath`. Either the file was not deployed, or the embedded path does not match the server's actual layout. Check the embedded path against where the files really live.

---

## Deployment checklist

An app that signs users in also works through [Authentication — Going to production](../auth/going-to-production.md), and [Staying secure](../security/staying-secure.md) gathers the tips that keep any Voltis app secure. Before going live, confirm the following:

- [ ] **The server runs a Bun version Voltis supports:** one inside the range the app's `package.json` names in `engines.bun`. An older Bun refuses to boot, and a newer release line boots with a warning. See [Running your app — The Bun version](../getting-started/running-your-app.md#the-bun-version).
- [ ] **If your host runs containers under gVisor,** as DigitalOcean App Platform and first-generation Google Cloud Run do, know that Bun 1.4.3 and later can freeze there under sustained load: the process stops answering, at full CPU, until it is restarted ([oven-sh/bun#46576](https://github.com/oven-sh/bun/issues/46576)). No Bun release fixes it yet. A health check that restarts the container limits the damage, and a host that does not use gVisor is not affected.
- [ ] **The app's migrations have run.** `database/migrations/` ships beside `dist/`, and before the new release starts the database is backed up, `db:migrate --dry-run` shows what will run, and `bun dist/main.compiled.js db:migrate` runs it (`bun voltis db:migrate` when running the source). See [Migrations — Deploying a release with migrations](../database/migrations.md#deploying-a-release-with-migrations).
- [ ] **If you run the source instead of a bundle:** the front end is built with `bunx vite build` into the `public/build/` you ship, and the app's dependencies are installed on the server with `bun install --production`. See [Running your app — Running the source instead](../getting-started/running-your-app.md#running-the-source-instead).
- [ ] **For a bundle:** build with `bun voltis build --minify` from the **same absolute path** the app will run from on the server.
- [ ] **For a bundle:** `dist/main.compiled.js` is present on the server.
- [ ] **For a bundle, `public/` is deployed beside `dist/`, from the same `voltis build`.** The bundle does not hold it: the server serves its files from disk, and reads the front end's manifest from `public/build/` as it starts, so a manifest that cannot be read stops the server. See [Static files](../core-concepts/http/static-files.md) and [Assets and Vite](../frontend/assets-and-vite.md#deploying).
- [ ] **For a bundle:** `config/*.ts` files are present on the server at the embedded `applicationBasePath`.
- [ ] **For a bundle:** `env.schema.ts` is present on the server at the embedded `applicationBasePath`.
- [ ] **For a bundle:** what the config files import is on the server: `node_modules/` (installed with `bun install --production`), `tsconfig.json`, and each app file a config file imports. See [What your config files import](#what-your-config-files-import).
- [ ] All required environment variables are set via your process manager or a `.env` file in the working directory.
- [ ] **`APP_KEY` is set in the production environment** with a fresh production key, never the same value as dev. Boot fails with `EncryptionKeyMissingError` or `InvalidKeyFormatError` if it's missing or malformed. See [Encryption — Configuration](../encryption/configuration.md).
- [ ] If rotating `APP_KEY`, the previous value is in `APP_PREVIOUS_KEYS` **before** the new key is rolled out. See [Encryption — Key rotation](../encryption/key-rotation.md).
- [ ] **Keyset pagination cursors and encrypted columns depend on `APP_KEY` too.** The default `pagination.cursor: 'encrypted'` in `config/pagination.ts` (and `'signed'`) protects every cursor under the app key, and every `.encrypted()` column is sealed under it — so a rotation without the previous key listed invalidates every cursor a client still holds and fails every encrypted-column read. Rotate with `APP_PREVIOUS_KEYS` in place. See [Pagination — cursors](../database/query-builder/pagination.md#cursors) and [Encrypted columns — key rotation](../database/query-builder/encrypted-columns.md#key-rotation).
- [ ] **Secrets are not committed to source control.**
- [ ] **HTTPS is handled in front of the app,** by nginx, a load balancer, or Cloudflare with a Cloudflare Tunnel or the Full (strict) encryption mode (never Flexible, which crosses the internet to your server unencrypted), and the app listens where only that proxy reaches it (`APP_HOSTNAME=127.0.0.1` behind a proxy on the same server). Voltis serves plain HTTP. See [HTTPS and TLS](./https-and-tls.md).
- [ ] If the app runs behind a reverse proxy or load balancer, **`TRUSTED_PROXIES` is set** to the proxy's address(es) — otherwise client IP, scheme, and host reflect the proxy, not the client. See [Trusted proxies](../core-concepts/http/trusted-proxies.md).
- [ ] If the app builds absolute URLs from the request host (every paginated response's `links`, which are request-host URLs by default), **`TRUSTED_HOSTS` is set** to your public host(s) — the host firewall then rejects a spoofed `Host` with `400`, so a shared cache in front of the app cannot be seeded with links to a host you do not own. See [Trusted hosts](../core-concepts/http/trusted-hosts.md) and [Pagination — Links and URLs](../pagination/links-and-urls.md#how-a-link-is-built).
- [ ] **`APP_URL` is your real public URL** (e.g. `https://app.example.com`) — [URL generation](../core-concepts/url-generation.md), [signed URLs](../core-concepts/signed-urls.md), and [redirects](../core-concepts/redirects.md) build absolute links against it (request-independent, by design), so a stale value sends every generated link — including the links in auth mail, such as a password reset link — to the wrong host. **Use an `https` address:** the session's cookie and every link an auth mail carries should travel over HTTPS, and in production the server warns as it starts when an app that signs users in has an `app.url` that is not `https`. It is validated at boot: a malformed value fails with `InvalidApplicationUrlError` rather than shipping broken links, and `""` is the explicit opt-out for an app that builds no absolute URLs. An empty `app.url` also leaves the CSRF check no origin to compare a browser's `Origin` header with, so a form a browser posts over plain HTTP, away from `localhost`, is refused ([CSRF protection](../session/csrf.md#where-the-request-came-from)).
- [ ] **`APP_URL` has no path when the app has a front end.** Links and redirects follow a path in it, but the front end loads from the root of the address, so its pages load without their scripts and styles; the server warns as it starts. See [Assets and Vite — An app below a path](../frontend/assets-and-vite.md#an-app-below-a-path).
- [ ] **`APP_DEBUG=false` where the app runs.** Debug mode is for development, and a production boot with it on warns on the `Application` channel. An error answer never shows a stack trace or detail of the server, whatever it says.
- [ ] **`APP_HASH_PEPPER` is set to a long random value, kept as a secret** and never committed, before the first password is stored. Every password hash depends on it, so changing it later stops every stored password verifying. See [Hashing — Pepper](../hashing/pepper.md).
- [ ] **`hashing.normalisePasswords` is decided before the first password is stored.** It ships `true`; changing it later stops some stored passwords verifying. See [Hashing — Passwords](../hashing/passwords.md#a-password-is-normalised-before-it-is-hashed).
- [ ] **`config/cors.ts` lists your app's real origins,** and only those, when another origin reads its routes. See [CORS](../core-concepts/http/cors.md).
- [ ] **`APP_ENV=production` is set** so cookies are marked `Secure` (HTTPS-only) — the default `secure: "auto"` resolves to off in any non-production environment, so a misset `APP_ENV` silently ships cookies without `Secure`. See [Cookies](../core-concepts/http/cookies.md). Only `APP_ENV=development` reads a Vite development server's address file or widens the content security policy for it, so a production server loads the built front end whatever files are on disk.
- [ ] **Database credentials come from the environment** — `DB_URL` (cloud-style, wins whole over the discrete fields) or the discrete `DB_*` vars. The shipped `config/database.ts` carries dev defaults (`localhost` / `voltis_dev`); those must never survive into production. See [Database — Configuration](../database/configuration.md).
- [ ] **Database TLS is on and verifying** — `ssl: { mode: 'verify-full', … }` on every production connection (or side). A production boot over a plaintext link warns loudly and the serve box shows `(unencrypted)`; treat that as a deployment error. See [Database — TLS](../database/tls.md).
- [ ] **`database.bootCheck` is a deliberate production choice** — `"require"` refuses to boot while the database is unreachable (right when the app is useless without it, and it keeps a broken instance out of the load balancer); `"warn"` boots and reports (right when the app must serve degraded) — with one carve-out: a server below the PostgreSQL 18 floor is reported as `unsupported` and aborts the boot under `"warn"` too. The template ships `"warn"`. See [Database — Monitoring](../database/monitoring.md#the-boot-health-check).
- [ ] **The database server is PostgreSQL 18 or later.** The floor is a compatibility contract, not an availability check: the boot probe aborts on an older server in every mode but `"off"`, and `"off"` skips the probe entirely — nothing else checks the version, so an older server is found only when a statement needs what the floor guarantees. See [Database — Monitoring](../database/monitoring.md#the-boot-health-check).
- [ ] **`streaming.idleTimeoutMs` is a deliberate choice** if the app uses `stream()`. It ships off (`null`): an abandoned stream holds its pooled connection, its locks and its implicit transaction, looks *active* to the server (so no idle-session timeout reclaims it), and inside a request is closed by the leak net at settlement — but a stream nothing settles (a script outside any request scope, or a command declaring `runsInRequestScope = false`) has only this window. Set it when streams run outside requests. See [Streaming — what a stream holds](../database/query-builder/streaming.md#what-a-stream-holds--read-this-before-you-ship-one).
- [ ] **The ORM's production-relevant settings in `config/database.ts` are deliberate.** Production here means `app.environment` is `"production"`, read once at boot. For a request or command that completed, the ORM's request-end report warns about staged writes never committed, and callbacks no commit took, in every environment (a failed one abandoned its writes on purpose); its check for tracked objects changed but never staged runs outside production, and in production only when `orm.warnUnstagedChangesInProduction` is `true` (it ships `false`, since the check compares every tracked object when a request ends — turn it on to hunt a suspected forgotten `stage()`, then off again). `orm.trackedObjectWarningThreshold` (10 000 by default; `null` turns it off) warns in production too, once per request scope that tracks more objects than it allows. See [Database — Configuration](../database/configuration.md) and [ORM — The unit of work](../database/orm/unit-of-work.md).
- [ ] **`annotations.enabled` is understood before it is switched on.** With it on, every statement carries the app name, framework version, route or command name and request id as a trailing SQL comment — names and ids reach the server's logs and `pg_stat_activity`, never parameter values. See [Database — Monitoring](../database/monitoring.md#statement-annotations).
- [ ] **If you enable HSTS (it is opt-in), `TRUSTED_PROXIES` must be set when TLS terminates at your proxy — or the header never emits.** `Strict-Transport-Security` is only sent on requests that resolve as secure, and behind an untrusted proxy every request looks like plain HTTP; the boot warns about exactly this configuration. Understand `includeSubDomains`' cross-subdomain reach before enabling from an apex domain. See [Security response headers — the nginx walkthrough](../core-concepts/http/security-headers.md#hsts-behind-a-tls-terminating-reverse-proxy-nginx).
- [ ] **`HTTP_MAX_BODY_SIZE` is sized for your real payloads** (16 MiB default) — oversized requests are rejected with `413` before handlers or validation run, and routes that genuinely accept more declare their own `.maxBodySize(...)`. See [Request size limits](../core-concepts/http/request-size-limits.md).
- [ ] **The `http.jsonBody` limits suit your largest JSON request** (64 levels and 100,000 values by default) — a JSON body past either is refused with `400` before any transform or handler reads it, since every value is walked on the server's one thread. Raise `maxValues` only as far as your largest batch needs. See [Request size limits — The shape of a JSON body](../core-concepts/http/request-size-limits.md#the-shape-of-a-json-body).
- [ ] **Fields that take long text declare it.** Every `v.string()` and `v.password()` field is refused past `validation.maxStringLength` (65,536 characters by default) before any rule runs; a field that legitimately takes more, such as an article body, declares `.max(n)` or `v.string({ maxBytes })` rather than the whole app raising the setting. See [Schemas and fields — framework-level string ceiling](../validation/schemas-and-fields.md#framework-level-string-ceiling).
- [ ] **`HTTP_SSE_HEARTBEAT_MS` sits below your proxy's read timeout** (15 000 ms default, comfortably under Nginx's 60-second `proxy_read_timeout`) if the app serves event streams — heartbeats are what keep quiet streams alive through the proxy and what detect dead connections. See [Server-sent events — Heartbeats](../core-concepts/http/server-sent-events.md#heartbeats).
- [ ] **Your orchestrator's termination grace period exceeds `APP_SHUTDOWN_TIMEOUT_MS`** (30 000 ms default) — under Kubernetes, `terminationGracePeriodSeconds` must sit comfortably above the framework's shutdown ceiling, or the orchestrator's `SIGKILL` lands before the framework can finish draining, log its diagnosis, and exit on its own. Tune the drain window itself with `APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS` (10 000 ms default). See [Graceful shutdown — Configuration](../system/shutdown.md#configuration).
- [ ] **`app.unhandledRejections` is a deliberate choice.** Under the shipped `'log'`, a promise rejected with nothing awaiting it is logged at `error` and the server carries on; under `'exit'` it ends the process, as an uncaught exception always does. See [Uncaught failures](../system/uncaught-failures.md#appunhandledrejections).
- [ ] **The server's process manager restarts it, with a restart limit.** An uncaught exception shuts the server down gracefully and exits with code `1`, and nothing in the framework starts it again: under systemd, `Restart=on-failure` with `StartLimitBurst` and `StartLimitIntervalSec`; under Docker, `restart: on-failure:5`. A detached server (`server:start`) is never restarted. See [Uncaught failures — A served application](../system/uncaught-failures.md#a-served-application).
- [ ] **Something reads each process's stderr.** A failure no log transport wrote — the log level dropped it, or every transport failed — is written there as one line, and so is a `fatal()` record of the application's own that no transport wrote immediately: the journal under systemd (`journalctl -u <service>`, see [Reading the journal](../system/uncaught-failures.md#reading-the-journal-under-systemd)), the container's log under Docker (`docker logs`), `storage/logs/server-console.log` for a detached server. Feed it to your alerting or error tracker as well as the log files. See [Uncaught failures — Stderr](../system/uncaught-failures.md#stderr-the-last-line-of-defence).
- [ ] **`storage/framework/` and `storage/logs/` are writable by the server process** — every `app.run()` records the running instance (`storage/framework/server.pid` + `server.status.json`, removed on graceful shutdown) and the log transports write under `storage/logs/`; a read-only `storage/` fails the start loudly rather than running unrecorded. Bake images with `storage/` empty (build artefacts under `storage/framework/cache/` stay on the build machine) and never copy another environment's `server.pid` into an image — a stale lock is self-healing but a needless warning. See [Detached server management — The instance files](../console/detached-server.md#the-instance-files).
- [ ] **If the app queues jobs, the queue's tables are installed** on the database each `database` queue connection uses, with `bun voltis queue:install-tables` (`--print` shows the SQL instead). A worker and the queue's commands check the tables first, and refuse to run naming a missing or mismatched one. See [Connections and drivers](../queue/connections-and-drivers.md).
- [ ] **`QUEUE_CONNECTION` names the connection the workers serve** (`database` in the shipped `config/queue.ts`). It defaults to `sync`, under which every job runs inside the request or command that queues it, and in production a connection on the `sync` driver logs a warning at its first job in each process. See [Running in production](../queue/production.md).
- [ ] **A queue worker's termination grace period covers its drain and its shutdown** — it must exceed `worker.drainTimeout` (30 seconds in the shipped `config/queue.ts`) plus `APP_SHUTDOWN_TIMEOUT_MS`, and allow for the longest `failed()` hook, or the orchestrator's `SIGKILL` lands while a job is still finishing. See [Running in production](../queue/production.md).
- [ ] **Worker containers restart on every exit** — under Docker, `restart: always`, never `on-failure`: a worker that recycles exits with code 0. See [Running in production](../queue/production.md).
- [ ] **Database connections add up across processes** — the server, each queue worker and each command run opens a pool for each side of each database entry it uses, up to that side's `pool.max`, and each worker's lease thread holds one more connection on the queue's database server. Keep the sum under each server's `max_connections`. See [Running in production](../queue/production.md).
- [ ] **If sessions are on, the session table is installed** on the database `session.connection` names, with `bun voltis session:install-table` (`--print` shows the SQL instead). A missing table fails the first request that needs it. An app with no database sets `session.enabled: false` in `config/session.ts`, or the boot fails. See [Sessions — Commands and pruning](../session/commands-and-pruning.md).
- [ ] **The session cookie has a `__Host-` name in production,** such as `__Host-user_session`, served over HTTPS: a browser then accepts the cookie only from your exact host, so no other subdomain can plant one. The name needs `Secure`, the path `/` and no domain, so choose it by environment. See [Sessions — Security](../session/security.md#the-cookie).
- [ ] **Expired sessions are pruned.** The framework schedules the prune hourly when `session.prune.queueConnection` (or the default queue connection) has the `database` driver and workers serve it; on a `sync` connection, run `bun voltis session:prune` from cron. An expired session never loads either way, so this only frees space. See [Sessions — The scheduled prune](../session/commands-and-pruning.md#the-scheduled-prune).
- [ ] **A change to `session.cookie.path` or `session.cookie.domain` comes with a new `session.cookie.name`.** Otherwise a browser holds the old cookie beside the new one until it expires, and gets no session while it sends both. See [Sessions — Configuration](../session/configuration.md#the-cookie).
- [ ] **If the app signs users in, auth's tables are installed** after the deploy that adds auth, with `bun voltis auth:install-tables` (`users:install` in a new app, which runs it and adds the starter kit's own columns). See [Authentication — Setting up](../auth/setting-up.md#installing-the-tables).
- [ ] **Auth mail is sent by a queue worker:** `auth.mail.queued` on, a queue connection with the `database` driver, and workers running. Sent inside the request, a reset link's or a magic link's email makes the request take longer for an address that has an account, which tells someone which addresses have accounts; a production boot warns about it. See [Auth mail](../auth/auth-mail.md#how-a-mail-is-sent).
- [ ] **Expired auth links and codes are pruned:** hourly, on a queue connection with the `database` driver, or with `bun voltis auth:prune` from cron. See [Authentication — Pruning](../auth/setting-up.md#pruning).
- [ ] **Log masking is on, and names your app's own secrets.** `logging.masking.enabled` is on in the shipped `config/logging.ts`; keep it on, and add the names of your app's own secret fields to `masking.fields.named`. See [Hiding secrets](../logging/masking.md).
- [ ] **User ids on log records match your privacy policy.** `logging.processors.userId`, on by default, puts the signed-in user's id on each record of their requests; set how long logs are kept to match. See [Processors](../logging/processors.md#useridprocessor).
- [ ] **`MAIL_MAILER` names a mailer that sends.** It defaults to `log`, which writes each mail to the log, links included, and sends nothing; a production boot warns about it. Set it to `smtp`, with your provider's `MAIL_HOST`, `MAIL_PORT`, `MAIL_USERNAME` and `MAIL_PASSWORD`. See [Mail — Going to production](../mail/going-to-production.md).
- [ ] **The mail server is reached with encryption:** `MAIL_ENCRYPTION` is `starttls` (port 587, the default) or `tls` (port 465). With `none` the mail and the login cross the network in plain text, and a production boot warns about it.
- [ ] **`MAIL_PASSWORD` is set from the deployment environment as a secret,** never committed. Voltis never writes it to a log.
- [ ] **The sender's address is your own.** Without `MAIL_FROM_ADDRESS`, the shipped `config/mail.ts` sends from the placeholder `hello@example.com`, and nothing warns about it. Use an address on your app's own domain, which your provider sends for, so auth mail is trusted and lands in the inbox.
- [ ] **`APP_URL` is right in every process that sends mail, the queue workers included.** Every link in a mail is a full URL built on it, since an inbox has no page to read a path against.
- [ ] **If the mail history is on (`MAIL_HISTORY_ENABLED=true`), its table is installed** with `bun voltis mail:install-table` (`--print` shows the SQL instead). See [Mail — The mail history](../mail/mail-history.md).
- [ ] **A file a mail reads from disk is on every host that sends:** an attachment named by its path and an image a mail view embeds, on the web server for a mail sent with `send()` and on each queue worker for a queued one. See [Mail — Attachments and images](../mail/attachments-and-images.md).
- [ ] **`allowMethodSpoofing` in `config/http.ts` is on only if every route a form reaches with it is in the web group,** whose [CSRF check](../session/csrf.md) refuses a form another site posts. A route outside that group has no such check, and with the setting on a form on another site reaches its `PUT`, `PATCH` and `DELETE` routes too. See [Views — Forms](../views/forms.md#a-form-that-updates-or-deletes).
- [ ] **The `referrerPolicy` keeps the path between your own pages if the app redirects back.** `no-referrer`, `origin` and `strict-origin` send every `context.redirect.back()`, and every redirect after a failed form validation, to its fallback; the default `strict-origin-when-cross-origin` keeps it. See [Redirects — When the browser does not say which page](../core-concepts/redirects.md#when-the-browser-does-not-say-which-page).
- [ ] **`logging.processors.requestId` stays on while request ids are shown to clients,** or an id a visitor quotes from an error page cannot be found in the logs; the boot warns when it is off and `http.requestId` shows ids. See [Request — Request id settings](../core-concepts/http/request.md#request-id-settings).
- [ ] **No CDN rule caches routes that set a cookie or run the session or auth middleware,** which is every route in the web group. The framework keeps every such response out of shared caches through its headers, but a rule that ignores the origin's headers overrides them. See [Caching — Caching pages at a CDN](../core-concepts/http/caching.md#caching-pages-at-a-cdn).
- [ ] Start the server from the application root, or set `cwd` explicitly: `bun dist/main.compiled.js` for a bundle, or `bun voltis serve` when you run the source, and `bun main.ts` when a process manager runs the source. On a host where nothing supervises the process, `bun voltis server:start` runs it detached with a managed lifecycle, with `--dist` for the bundle — see [Detached server management](../console/detached-server.md).

---

## Verifying config loads correctly

After starting the server, check its logs. A successful boot prints:

```
Application boot process started...
Loading configuration...
Configuration loaded successfully.
```

If configuration does not load, the log will stop at `Loading configuration...` and a fatal error banner will be printed. The error message will describe what failed — a missing variable, a validation error, or a file not found.

---

## Summary table

| What | Bundled into `dist/`? | Must deploy? | Notes |
|---|---|---|---|
| `main.ts` + framework code | **Yes** | No | Included in bundle via `bun build` |
| `modules/**` and `shared/**` (scanned userland class constructors) | **Yes** | No | Inlined via class registry static imports |
| `dependency-map.json` (parameter metadata) | **Yes** | No | Embedded as JSON payload in bundle |
| `class-registry.generated.ts` | **Yes** (source bundled in) | No | Becomes part of `main.compiled.js` |
| `config/*.ts` | **No** | **Yes** | Loaded from disk at boot |
| `env.schema.ts` | **No** | **Yes** | Loaded from disk at boot |
| `.env` | **No** | Recommended | Or set vars in process manager |
| `storage/framework/cache/` | No | No | Intermediate build artefacts, stays on build machine |

---

## Future: embedded config

> **Planned — not yet available.**

A future Voltis release will allow config files to be bundled directly into the production artefact, eliminating the need to deploy `config/*.ts` and `env.schema.ts` alongside the bundle. When that lands, the tradeoff will be: config changes require a rebuild, but deployments become a single file. The current "config on disk" model will remain supported.

---

## Related

- [Production builds](./production-builds.md) — `voltis compile`, `voltis build`, and the full build pipeline.
- [HTTPS and TLS](./https-and-tls.md) — serving the app over HTTPS from behind nginx, a load balancer or Cloudflare, behind the checklist's HTTPS and proxy items.
- [Environment variables](../config/env.md) — `env.schema.ts`, `.env` precedence, validation rules.
- [Configuration overview](../config/index.md) — `env()`, `config()`, and the config tree.
- [Trusted proxies and forwarded headers](../core-concepts/http/trusted-proxies.md) — the `TRUSTED_PROXIES` / `TRUSTED_PROXY_*` env vars and `config/http.ts` for apps deployed behind a proxy or load balancer.
- [Trusted hosts](../core-concepts/http/trusted-hosts.md) — the `TRUSTED_HOSTS` allowlist firewall for safe absolute-URL building.
- [Request size limits](../core-concepts/http/request-size-limits.md) — the `HTTP_MAX_BODY_SIZE` request-body cap and its `InvalidBodySizeLimitError` boot validation.
- [Cookies](../core-concepts/http/cookies.md) — the secure-by-default cookie subsystem; `secure: "auto"` keys off `APP_ENV=production`.
- [Security response headers](../core-concepts/http/security-headers.md) — the default hardening headers, their `InvalidSecurityHeadersConfigError` boot validation, and the HSTS-behind-a-proxy deployment walkthrough.
- [Database — Configuration](../database/configuration.md) — the `DB_*` env vars, the required `config/database.ts` keys, and the boot-time validation behind the checklist's database items.
- [Pagination — Configuration](../pagination/configuration.md) — the required `config/pagination.ts` keys, their boot validation, and the cursor-protection note behind the checklist's `APP_KEY` item.
- [Query builder](../database/query-builder/index.md) — the pages behind the checklist's `pagination.cursor`, encrypted-column and `streaming.idleTimeoutMs` items.
- [ORM — Working at scale](../database/orm/working-at-scale.md) — the tracking warning behind the checklist's `orm.trackedObjectWarningThreshold` item, and how a long read holds fewer objects.
- [Uncaught failures](../system/uncaught-failures.md) — `app.unhandledRejections`, the exit code an uncaught exception ends the server with, and the stderr line behind the checklist's restart and stderr items.
- [Running in production](../queue/production.md) — the sums, grace periods and restart policies behind the checklist's queue items.
- [Connections and drivers](../queue/connections-and-drivers.md) — `config/queue.ts`, `QUEUE_CONNECTION`, and `queue:install-tables` with the SQL it runs.
- [Sessions — Configuration](../session/configuration.md) — every `config/session.ts` setting and the boot checks behind the checklist's session items.
- [Sessions — Commands and pruning](../session/commands-and-pruning.md) — `session:install-table` and the prune behind the checklist's session items.
- [Caching](../core-concepts/http/caching.md) — the private default, and caching pages at a CDN beside per-visitor ones.
- [Mail — Going to production](../mail/going-to-production.md) — the provider, DNS records, workers and files behind the checklist's mail items.
- [Mail — Configuration](../mail/configuration.md) — every `config/mail.ts` setting and `MAIL_*` variable, and what fails the boot.
- [Authentication — Going to production](../auth/going-to-production.md) — the checklist for an app that signs users in, behind the checklist's auth items.
- [Staying secure](../security/staying-secure.md) — quick tips for keeping a Voltis app secure, before you deploy and after.

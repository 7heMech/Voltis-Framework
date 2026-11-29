#!/usr/bin/env bun
/**
 * E2E build smoke test for apps/example-app.
 *
 * This script is intentionally NOT part of the `test` or `bun test src/` workflow.
 * It is a heavy-weight check that should be run explicitly before a release or
 * after significant changes to the compile/build pipeline.
 *
 * Run from the repo root:
 *   bun apps/example-app/scripts/e2e-build-smoke-test.ts
 *
 * No step needs a database: no page or route the smoke opens saves a
 * session or runs a query, and the boot's own check of the database
 * `config/database.ts` names only warns, so that database need not be
 * running.
 *
 * What it verifies:
 *   1. `voltis build --minify` succeeds (exit 0).
 *   2. The compiled bundle boots without crashing (all DI resolved, routes compiled).
 *   3. Core HTTP routes respond with the expected JSON shapes via real HTTP requests.
 *   4. DI injection is minification-safe — controller constructors resolve their
 *      declared dependencies through the compiled class registry (identity lookup,
 *      not .name lookup), and the DI-resolved handler's output appears in the response.
 *   5. The validated env → module `config()` hook → global config tree path is
 *      intact end-to-end (asserted by a config value surfaced in the response).
 *   6. Per-controller exception dispatch survives minification — a `this.notFound()`
 *      call routes through prototype-chain matching to the controller's custom
 *      `ControllerExceptionHandler.render()`.
 *   7. Validation schema field discovery + `ValidationException` → 422 mapping
 *      survive minification (asserted by a POST with an invalid body).
 *   8. Parameterised middleware (`.with(...)`) + nested middleware-group
 *      composition survive minification — the route-level
 *      `CalendarThrottleMiddleware.with(5, '1h')` must still receive its
 *      bound args at `handle()` time, and the composed `CalendarAdmin` group
 *      must still expand to its constituent middleware.
 *   9. Content negotiation survives minification — a `GET /negotiated` request
 *      with `Accept: application/xml` selects the non-default XML branch of
 *      `context.respondTo({...})` (proving the choice is Accept-driven, not a
 *      fixed first-branch fallback) and serialises through the bundled XML
 *      engine. The `MediaType` string literals the negotiator and the produces
 *      gate match on are exactly the kind of identity that must not be
 *      `.name`-derived.
 *  10. Trusted-proxy resolution survives minification + the full boot wiring.
 *      The ForwardedHeaderResolver (DI-registered in HttpFrameworkModule and
 *      threaded SystemKernel -> ServerManager -> HttpServer -> HttpRequest) is
 *      exercised end-to-end against the minified bundle in THREE connection
 *      modes, each a separate spawned process configured purely via env vars —
 *      the example-app's own config/.env are never modified, so `voltis dev`
 *      and manual runs always stay on the direct path:
 *        - direct (the default): a spoofed `X-Forwarded-*` is IGNORED — safe by
 *          default through a real, minified server;
 *        - behind a trusted proxy (`X-Forwarded-*`): client IP / scheme / host
 *          are resolved, and a non-allowlisted `Host` is rejected 400 by the
 *          host firewall (proving `UntrustedHostException` survives mangling);
 *        - behind a trusted proxy (RFC 7239): a `Forwarded` header presented
 *          together with a legacy `X-Forwarded-*` is rejected 400
 *          (`ConflictingForwardedHeadersException`).
 *  11. The request-body size cap survives minification — a POST over a route's
 *      `.maxBodySize(ByteSize.kibibytes(1))` override is rejected with the
 *      framework's negotiated 413 `payload_too_large` (route-builder metadata,
 *      kernel effective-limit resolution, and `PayloadTooLargeException`
 *      dispatch all post-mangle), while an under-cap POST reads the body
 *      normally.
 *  12. URL generation, signed URLs, and redirects survive minification (the
 *      `Links` showcase module). Named-route / controller-action / signed-URL
 *      generation produce the pinned absolute URLs; `context.redirect.route()`
 *      issues a working redirect to a named route; and a full signed-URL
 *      round-trip proves a freshly-generated signature VERIFIES through the
 *      `signed` middleware (200) while a tampered or unsigned request is
 *      rejected (403) — exercising the reverse-route registry, the materialiser,
 *      the DI-resolved UrlGenerator, and HMAC verification end-to-end.
 *  13. Graceful shutdown survives minification — every long-lived server this
 *      script boots is stopped with a real SIGTERM, never a fire-and-forget
 *      kill. The signal handler, shutdown coordinator, module teardown and
 *      container disposal must all run post-mangle: the process must exit 0
 *      within a bounded window, and (the signal that the serve command's
 *      DI-attached ShutdownConsoleReporter ran to completion) the captured
 *      output must carry the reporter's shutdown-complete line.
 *  14. The default security response headers survive minification — the
 *      SecurityHeaderStamper is a typeName-registered framework singleton
 *      threaded SystemKernel -> ServerManager -> HttpServer -> HttpKernel,
 *      and a broken registration or threading has NO error path: the
 *      finalisation stamp would just silently vanish. A direct-mode response
 *      must carry the zero-config defaults (nosniff / SAMEORIGIN /
 *      strict-origin-when-cross-origin / X-XSS-Protection 0) with HSTS
 *      correctly absent over plain HTTP, and the trusted-proxy phase must
 *      emit the app's opted-in HSTS policy once a trusted `X-Forwarded-Proto:
 *      https` makes `request.secure()` true — the MVP deployment shape
 *      (TLS terminated at nginx, the app on plain HTTP behind it).
 *      Default values alone cannot expose one failure mode: SystemKernel
 *      falls back to the DEFAULT policy when the container resolve comes up
 *      empty, producing byte-identical default headers with the DI leg
 *      severed. The app's configured Permissions-Policy — a header the
 *      fallback can never emit — is therefore asserted verbatim on the
 *      wire, proving the CONFIGURED policy crossed config -> registration
 *      -> resolve -> stamp intact.
 *  15. The detached server lifecycle survives minification — the bundle's
 *      bootless `server:*` commands are driven end-to-end on their own port:
 *      `server:start --dist` detaches a child running the SAME bundle,
 *      writes the instance lock + status heartbeat, and the child answers a
 *      direct HTTP fetch; `server:status` exits 0 reporting the running pid;
 *      `server:restart --dist` replaces the instance (fresh pid in the lock,
 *      old pid dead); `server:stop` ends it via the graceful branch, sweeps
 *      both instance files, and flips `server:status` to its not-running
 *      exit code. The detached child is session-independent — NOT a child of
 *      this script — so the survivor safety net tracks it by pid from the
 *      lock file and reaps it (SIGKILL + instance-file sweep) on any abort.
 *  16. The ambient request scope survives minification — /calendar-request-scope
 *      reads the request-scoped Visit facade three ways (curated static,
 *      current(), helper twin) from a plain closure the kernel threads no
 *      store into: resolution rides the AsyncLocalStorage frame the kernel
 *      opens per request, the Symbol.for slot key, and the recipe's
 *      constructor-identity registration — none of which may be
 *      `.name`-derived. Within one response all three tokens must match
 *      (per-request memoisation through the recipe slot); across two
 *      sequential requests the tokens must differ (no cross-request leakage
 *      through the process-wide slot).
 *  17. The Database module's wiring survives minification. `GET
 *      /database/wiring` opens no socket, so it asserts what a machine
 *      with no Postgres can still prove: the framework registrations
 *      resolve through their explicit `typeName` literals (never
 *      `.name`), the `DB` facade slot is bound, `boot()` ran the
 *      liveness check and recorded its verdict, and the default
 *      connection's pools were constructed. The QUERY path — and with
 *      it the framework's only request-scoped registration,
 *      `DatabaseRequestState` — needs a live server, so it stays with
 *      the module's own live tier (a CI Postgres service is tracked as
 *      VOLT-447) rather than making this script depend on one.
 *  18. Event dispatch survives minification. `POST /activity/ping`
 *      dispatches an event from a controller and reports which listeners
 *      heard it: two listener classes registered in one call, a
 *      subscriber, and a closure registered for the event's base class,
 *      which only the prototype walk reaches. Registration keys on class
 *      identity and listener classes resolve through the compiled class
 *      registry, so a `.name`-derived lookup, a listener class the build
 *      did not register, or a broken walk fails here. Releasing domain
 *      events at commit needs a live server, and stays with the
 *      Database module's live tier.
 *  19. Jobs and queued listeners survive minification, under the sync
 *      driver the example-app runs by default. `POST
 *      /api/calendar/sync/google` queues SyncCalendarJob, which runs at
 *      once: the job resolves through its class key, its sync service
 *      arrives through its constructor (an interface binding) and its
 *      read model through `handle()`, and the event it dispatches reaches
 *      a queued listener, which runs as a job of its own and records the
 *      sync at `GET /activity`. `outlook` is dropped by the handler
 *      `bootstrap/JobKernel.ts` maps, so it answers 202 with nothing
 *      recorded (a lost mapping would fail the job and answer 500), and
 *      `unavailable` fails on its one attempt and comes back to the
 *      controller as a 503, so the exception's class survives the trip.
 *      The bundle's output must carry the sync driver's warning that the
 *      route's delay was not honoured, and name the job. Workers, the lease
 *      thread and the scheduler need a database, so they are checked by
 *      hand against the built bundle instead.
 *  20. Views and the front-end build survive minification. The build step
 *      now runs Vite first, so the bundle is served beside a real
 *      `public/build/`. `GET /` is a server-rendered view inside a layout,
 *      whose <style> tag must carry the same nonce as the response's
 *      content security policy. `GET /_diagnostics/shell` is the Vue
 *      application's shell, whose asset tags are read from the build's
 *      manifest: a hashed script and stylesheet, each with the nonce. The
 *      script it names is then served from `public/build/` as a file
 *      that may be cached for a year, and answers `304` to its own
 *      `ETag`. `GET /error-404-demo` renders the view
 *      `bootstrap/HttpKernel.ts` maps to `404`, a map keyed by status
 *      whose values are classes. And three addresses must stay closed: a
 *      missing `/data` route asked for as JSON gets the JSON `404` and
 *      never the fallback route's shell, a path under `modules/` is not
 *      served, and `public/robots.txt` is. The streaming demo's own
 *      entry, which the manifest names, is served from `public/build/`
 *      too. And a sentence from a Vue page, and one
 *      from a class under a `resources/` folder, must each be in the
 *      browser's build and nowhere in the server's bundle. The pages
 *      that write to the session, which needs a database, are checked
 *      by hand against the built bundle instead: `/streaming`, whose
 *      CSRF meta tag saves one, and the rest of the web group
 *      (`/calendar`, the fallback route's shell, the subscribe form's
 *      redirect back).
 *  21. Mail survives minification, from a bundle of its own on the
 *      `log` mailer and the sync queue connection.
 *      `GET /mail-demo/preview`, the frame the demo page shows the
 *      mail's HTML body in, builds the mail with `preview()` through the
 *      `MailManager` the demo's controller injects, and sends nothing.
 *      `POST /api/calendar/mail/reminder` sends one mail, and
 *      `POST /api/calendar/mail/reminder/queued` queues one, which the
 *      sync connection sends before the response. Each mail is checked
 *      two ways: by the Mail module's events, which the app's own
 *      subscriber records at `GET /activity`, and by the line the log
 *      mailer writes, which the bundle's output must carry exactly once
 *      for each route. None of these requests saves a session; the demo
 *      page itself, whose form and notice use the session, is checked by
 *      hand.
 *
 * Every bundle this script starts is given no MAIL_* variable but the
 * ones it sets itself, and Bun's own reading of `.env` files is turned
 * off in it, so the mail settings in a developer's `.env`, which can
 * name a real mail server and its login, never reach an app it boots.
 * The detached server of Step 9, which `server:start` starts with that
 * reading on, inherits a placeholder for each MAIL_* variable instead,
 * which a `.env` value never replaces. A preflight check shows, whatever
 * the developer's `.env` holds, that a bundle is given only the MAIL_*
 * variables the smoke sets.
 *
 * Failure modes caught:
 *   - Missing `export` keyword on a controller / service definition class.
 *   - Non-exported classes that break `loadConstructorForClassKey` in prod.
 *   - Module boot failures (wrong registry, missing module entry).
 *   - Serialisation / deserialisation regressions in the dependency-map payload.
 *   - Config tree lookups silently returning `undefined` for module-contributed values.
 *   - Exception handler chain falling back to the framework default when a custom
 *     controller handler should have rendered.
 *   - Validation schema reflection missing fields or the HTTP boundary failing to
 *     translate `ValidationException` to a 422 with a field-errors map.
 *   - Content-negotiation selection or XML serialisation breaking once bundled /
 *     minified (the XML engine failing to bundle, or `MediaType` matching
 *     collapsing under identifier mangling so the wrong branch is selected).
 *   - The trusted-proxy resolver failing to register or thread through the
 *     minified bundle (forwarded headers silently ignored, or the host-firewall
 *     / conflicting-headers exceptions not rendering once class names mangle).
 *   - The security-header stamper failing to register or thread through the
 *     bundle (default headers silently absent from every response, the
 *     HSTS gate never firing behind a trusted proxy, or a severed DI leg
 *     silently downgrading the configured policy to the built-in defaults).
 *   - A SIGTERM that kills the bundle without the graceful sequence (signal
 *     handlers not installed, a shutdown step crashing or hanging post-mangle,
 *     or the process exiting non-zero after a clean teardown).
 *   - The Database module failing to wire once bundled — a mangled
 *     `typeName` breaking a framework registration, the DB facade slot
 *     never binding, or boot()'s liveness check silently not running.
 *   - A job or queued listener failing to resolve by its class key once
 *     bundled, a job's injection breaking, or the job kernel's exception
 *     mapping lost to mangling (a dropped job failing instead).
 *   - A view failing to render once bundled, the nonce missing from a
 *     view's tags or differing from the policy's, the build's manifest
 *     not found by the bundle (asset tags missing, or naming files that
 *     are not there), a built file served without its cache header, the
 *     app's error view lost to mangling (the built-in page shown instead),
 *     or the fallback route answering a request that is not for a page.
 *   - A mail class, its mail view, a controller injecting `MailManager` or
 *     the log mailer failing once bundled, the preview frame sending a
 *     mail, a mail route sending no mail or more than one, or the Mail
 *     module's events not reaching the app's subscriber.
 *   - The server:* control plane breaking once bundled — the launcher never
 *     confirming readiness, the instance lock / status heartbeat not written
 *     or not swept, restart leaving the old instance alive on the port, or
 *     stop leaving the lock behind (which would block every later start).
 */

import { resolve as resolvePath, dirname as dirnamePath } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Subprocess } from "bun";

/**
 * A piece of text a bundle's output must carry by the time it stops, and
 * what its absence would mean, for the failure message. With
 * `occurrences`, the output must carry it exactly that many times.
 */
type RequiredOutputFragment = { readonly fragment: string; readonly meaning: string; readonly occurrences?: number };

// The precise shape bootBundle spawns (stdin ignored, both output pipes
// captured) — `ReturnType<typeof Bun.spawn>` would widen `.stdout` /
// `.stderr` to the union of every spawn configuration, losing the
// ReadableStream narrowing stopBundleGracefully's pipe drains rely on.
type BundleProcess = Subprocess<"ignore", "pipe", "pipe">;

const exampleAppBasePath = resolvePath(
    fileURLToPath(import.meta.url),
    "../../"
);

const voltisCliPath = resolvePath(
    exampleAppBasePath,
    "../../packages/voltis-framework/bin/voltis.ts"
);

const bundlePath = resolvePath(exampleAppBasePath, "dist/main.compiled.js");

// Each connection mode gets its own port so a process can be booted, exercised,
// and killed without racing the next boot on a not-yet-released socket.
const directPort = 4812;
const proxyXForwardedPort = 4813;
const proxyForwardedPort = 4814;

// The detached-server lifecycle (Step 9) owns its own port too — the
// server:start child must never race the Step 2-7 bundles for a socket.
const detachedServerPort = 4815;

// The mail bundle (Steps 10-11) has a port of its own as well.
const mailBundlePort = 4816;

// Where the detached server records itself (Step 9): the instance lock and
// the status heartbeat, both under the app root. The survivor reaper sweeps
// these after a SIGKILL so an aborted run cannot leave a stale lock naming a
// live pid — which would make the next run's server:start refuse to launch.
const detachedServerPidFilePath = resolvePath(exampleAppBasePath, "storage/framework/server.pid");
const detachedServerStatusFilePath = resolvePath(exampleAppBasePath, "storage/framework/server.status.json");

// How long a SIGTERM'd bundle gets to run its graceful shutdown and exit.
// An idle server (no in-flight requests) tears down in tens of milliseconds,
// so this is pure headroom for a loaded CI box — while staying below the
// app's 30s shutdown watchdog so a hung teardown fails HERE with this
// script's diagnostics rather than as the framework's own force-exit.
const gracefulShutdownExitTimeoutMs = 15_000;

// How long one server:* control command (Step 9) gets to settle. Each
// command carries its own internal budget — server:start polls readiness for
// up to 30s, server:stop waits out the server's recorded shutdown budget —
// so this is pure headroom above the largest of them, existing only so a
// wedged control command fails HERE with diagnostics instead of stalling
// the whole script.
const serverControlCommandTimeoutMs = 60_000;

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function log(message: string): void
{
    console.log(`[e2e] ${message}`);
}

/** Full-line green success output (tick + text); skipped when NO_COLOR is set. */
function logSuccessComplete(message: string): void
{
    const line = `[e2e] ${message}`;

    if (process.env["NO_COLOR"] !== undefined)
    {
        console.log(line);
        return;
    }

    const green = "\u001b[32m";
    const reset = "\u001b[0m";
    console.log(`${green}${line}${reset}`);
}

// Every child this script boots, so fail() can SIGKILL survivors before
// exiting. With fixed ports 4812-4814 and 4816 an orphaned bundle would
// poison the NEXT run: bootBundle's readiness poll would succeed against
// the stale process and smoke-test the previous build.
const bootedServerProcesses = new Set<BundleProcess>();

// The detached server (Step 9) is NOT a child of this script — server:start
// spawns it into its own session, so there is no Subprocess handle to hold.
// It is tracked by pid instead, read back from the instance lock the
// launcher writes, so the fail() path can reap it exactly like the direct
// children above: an orphaned detached server would poison port 4815 for
// the next run the same way an orphaned bundle would poison 4812-4814.
const detachedServerPidsToReap = new Set<number>();

/**
 * Liveness probe via signal 0 — the ProcessSignaller semantics: EPERM
 * proves a process exists under another user (alive for our purposes),
 * while ESRCH and any other delivery failure mean no such process.
 */
function isProcessAlive(pid: number): boolean
{
    try
    {
        process.kill(pid, 0);
        return true;
    }
    catch (signalError)
    {
        return (signalError as NodeJS.ErrnoException).code === "EPERM";
    }
}

/**
 * SIGKILL any tracked detached server still alive, then sweep its instance
 * files — a SIGKILL'd server cannot remove them itself, and a stale lock
 * naming a live-looking pid would block the next run's server:start. Runs
 * only when Step 9 actually launched something: sweeping the instance files
 * unconditionally could orphan a server an operator started outside this
 * script before the detached section ever ran.
 */
function killDetachedServerSurvivors(): void
{
    if (detachedServerPidsToReap.size === 0)
    {
        return;
    }

    for (const detachedServerPid of detachedServerPidsToReap)
    {
        if (isProcessAlive(detachedServerPid) === false)
        {
            continue;
        }

        try
        {
            process.kill(detachedServerPid, "SIGKILL");
        }
        catch (signalError)
        {
            console.error(
                `[e2e] WARN: could not SIGKILL surviving detached server pid ${detachedServerPid}: ${String(signalError)} — ` +
                `port ${detachedServerPort} may stay occupied for the next run.`
            );
        }
    }

    rmSync(detachedServerPidFilePath, { force: true });
    rmSync(detachedServerStatusFilePath, { force: true });
}

function killSurvivingServerProcesses(): void
{
    for (const bootedProcess of bootedServerProcesses)
    {
        if (bootedProcess.exitCode === null && bootedProcess.signalCode === null)
        {
            bootedProcess.kill("SIGKILL");
        }
    }

    killDetachedServerSurvivors();
}

function fail(message: string): never
{
    killSurvivingServerProcesses();
    console.error(`\n[e2e] FAIL: ${message}`);
    process.exit(1);
}

async function sleep(milliseconds: number): Promise<void>
{
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

async function httpRequest(
    port: number,
    method: HttpMethod,
    path: string,
    jsonBody?: unknown,
    extraHeaders?: Record<string, string>
): Promise<{ status: number; body: unknown; headers: Headers }>
{
    const requestInit: RequestInit = {
        method: method,
        redirect: "follow",
    };

    const headers: Record<string, string> = { ...(extraHeaders ?? {}) };

    if (jsonBody !== undefined)
    {
        headers["Content-Type"] = "application/json";
        requestInit.body = JSON.stringify(jsonBody);
    }

    if (Object.keys(headers).length > 0)
    {
        requestInit.headers = headers;
    }

    const response = await fetch(`http://127.0.0.1:${port}${path}`, requestInit);

    // Read the body exactly once. `response.json()` then `response.text()` on failure
    // can throw "Body already used" because the fetch body stream is single-use.
    const rawBodyText = await response.text();

    let body: unknown = rawBodyText;

    if (rawBodyText.length > 0)
    {
        try
        {
            body = JSON.parse(rawBodyText) as unknown;
        }
        catch
        {
            body = rawBodyText;
        }
    }

    return { status: response.status, body: body, headers: response.headers };
}

type SmokeTest = {
    readonly description: string;
    readonly method: HttpMethod;
    readonly path: string;
    readonly jsonBody?: unknown;
    readonly headers?: Record<string, string>;
    readonly expectedStatus: number;
    readonly bodyCheck: (body: unknown) => boolean;
    readonly headerCheck?: (headers: Headers) => boolean;
};

/**
 * A MAIL_* variable the smoke adds to the environment it reads the app
 * folder's from, as a developer's shell or `.env` could add one, so the
 * preflight check can show that `environmentForBundle()` removes it
 * whatever the developer's `.env` holds.
 */
const inheritedMailSentinelName = "MAIL_SMOKE_INHERITED_SENTINEL";

/**
 * A MAIL_* variable the preflight check writes into the `.env` file of
 * a folder of its own, to show that a process started the way every
 * bundle is does not read `.env` files.
 */
const envFileMailSentinelName = "MAIL_SMOKE_ENV_FILE_SENTINEL";

/**
 * The variables a process started in the example app's folder has: this
 * script's own, with `inheritedMailSentinelName` added, and those Bun
 * reads from the app's `.env` files, which it reads only for a process
 * started in that folder. They are read once, from a child started
 * there, so the smoke gives its bundles the same variables whether it is
 * run from the repository's root or from the app's folder.
 */
function readAppFolderEnvironment(): Readonly<Record<string, string>>
{
    const environmentProcess = Bun.spawnSync(
        ["bun", "--print", "JSON.stringify(process.env)"],
        {
            cwd: exampleAppBasePath,
            env: { ...process.env, [inheritedMailSentinelName]: "set by the smoke" },
            stdout: "pipe",
            stderr: "pipe",
        }
    );

    if (environmentProcess.exitCode !== 0)
    {
        fail(
            `could not read the environment of a process started in ${exampleAppBasePath} ` +
                `(exit ${environmentProcess.exitCode}): ${environmentProcess.stderr.toString().trim()}`
        );
    }

    const printedEnvironment = JSON.parse(environmentProcess.stdout.toString()) as Record<string, unknown>;

    return Object.fromEntries(
        Object.entries(printedEnvironment).filter((variable): variable is [string, string] => typeof variable[1] === "string")
    );
}

/**
 * The mail settings every bundle is started with: the log mailer, which
 * sends nothing, and no mail history, whose table would be in a database
 * the smoke never needs.
 */
const bundleMailSettings: Readonly<Record<string, string>> = {
    MAIL_MAILER: "log",
    MAIL_HISTORY_ENABLED: "false",
};

/**
 * The environment a bundle is started with: the app folder's, less every
 * MAIL_* variable, with `bundleMailSettings` and then `variables` set
 * over it. A developer's `.env` can name a real mail server and its
 * login, and none of it may reach an app this script boots, so every
 * bundle is also started through `bundleCommandLine()`, with
 * `--no-env-file`: without it, Bun would read the app's `.env` again in
 * the bundle's own process and put back each MAIL_* variable removed
 * here. A MAIL_* variable the smoke does not set takes the value
 * `config/mail.ts` falls back to.
 */
function environmentForBundle(variables: Readonly<Record<string, string>>): Record<string, string>
{
    const variablesWithoutMail = Object.entries(appFolderEnvironment)
        .filter(([variableName]) => variableName.startsWith("MAIL_") === false);

    return {
        ...Object.fromEntries(variablesWithoutMail),
        ...bundleMailSettings,
        ...variables,
    };
}

/**
 * A value for each MAIL_* variable the app's `env.schema.ts` declares,
 * other than the two `bundleMailSettings` sets. Each is one the schema
 * accepts, and none names a real mail server or login.
 */
const detachedServerMailPlaceholders: Readonly<Record<string, string>> = {
    MAIL_HOST: "127.0.0.1",
    MAIL_PORT: "587",
    MAIL_USERNAME: "e2e-smoke-placeholder",
    MAIL_PASSWORD: "e2e-smoke-placeholder",
    MAIL_ENCRYPTION: "starttls",
    MAIL_FROM_ADDRESS: "hello@example.com",
    MAIL_FROM_NAME: "Voltis e2e smoke",
};

/**
 * The MAIL_* variables the detached server of Step 9 is given on top of
 * `environmentForBundle()`. `server:start` starts that server with
 * Bun's reading of `.env` files on, so the server would read each
 * MAIL_* variable of the app's `.env` back. A `.env` value never
 * replaces a variable a process inherits, though, so each MAIL_*
 * variable the app folder's environment holds is set here, and the
 * server inherits it through `server:start`. A variable the schema
 * declares is set to its placeholder in
 * `detachedServerMailPlaceholders`, and any other variable to an empty
 * value, which nothing in the app reads. The server sends no mail.
 */
function mailPlaceholdersForDetachedServer(): Record<string, string>
{
    const placeholders: Record<string, string> = {};

    for (const variableName of Object.keys(appFolderEnvironment))
    {
        if (variableName.startsWith("MAIL_") && Object.hasOwn(bundleMailSettings, variableName) === false)
        {
            placeholders[variableName] = detachedServerMailPlaceholders[variableName] ?? "";
        }
    }

    return placeholders;
}

/**
 * The command line of a Bun process that reads no `.env` file: `bun
 * --no-env-file` followed by `bunArguments`.
 */
function bunCommandLineWithoutEnvFiles(...bunArguments: readonly string[]): string[]
{
    return ["bun", "--no-env-file", ...bunArguments];
}

/**
 * The command line every bundle this script starts is run with: the
 * compiled bundle, given `commandArguments`, in a Bun process that reads
 * no `.env` file.
 */
function bundleCommandLine(...commandArguments: readonly string[]): string[]
{
    return bunCommandLineWithoutEnvFiles(bundlePath, ...commandArguments);
}

/**
 * Show that a bundle is given no MAIL_* variable but the ones
 * `bundleMailSettings` sets, whatever the developer's `.env` holds. A
 * child started the way every bundle is, through
 * `bunCommandLineWithoutEnvFiles()` with `environmentForBundle()`,
 * prints the names of its MAIL_* variables. The app folder's
 * environment holds `inheritedMailSentinelName`, so a lost filter in
 * `environmentForBundle()` shows; and the child runs in a folder of its
 * own whose `.env` sets `envFileMailSentinelName`, so a lost
 * `--no-env-file` shows.
 */
async function checkNoMailVariableReachesBundles(): Promise<void>
{
    log("Preflight — checking that a bundle is given no MAIL_* variable but the smoke's own");

    const probeFolderPath = await mkdtemp(resolvePath(tmpdir(), "voltis-e2e-mail-env-"));

    await writeFile(resolvePath(probeFolderPath, ".env"), `${envFileMailSentinelName}=set by a .env file\n`, "utf-8");

    const probeProcess = Bun.spawnSync(
        bunCommandLineWithoutEnvFiles(
            "--print",
            "JSON.stringify(Object.keys(process.env).filter((name) => name.startsWith('MAIL_')).sort())"
        ),
        {
            cwd: probeFolderPath,
            env: environmentForBundle({}),
            stdout: "pipe",
            stderr: "pipe",
        }
    );

    await rm(probeFolderPath, { recursive: true, force: true });

    if (probeProcess.exitCode !== 0)
    {
        fail(
            `could not list the MAIL_* variables a bundle is given (exit ${probeProcess.exitCode}): ` +
                probeProcess.stderr.toString().trim()
        );
    }

    const expectedNames = Object.keys(bundleMailSettings).sort();
    const givenNames = JSON.parse(probeProcess.stdout.toString()) as string[];

    if (JSON.stringify(givenNames) !== JSON.stringify(expectedNames))
    {
        const extraNames = givenNames.filter((variableName) => expectedNames.includes(variableName) === false);

        fail(
            `a bundle would be given the MAIL_* variables ${JSON.stringify(givenNames)}, where it must be given ` +
                `exactly ${JSON.stringify(expectedNames)}. The extra ones, ${JSON.stringify(extraNames)}, came ` +
                "from the app folder's environment or from a .env file."
        );
    }

    log("Preflight PASSED — a bundle is given only the MAIL_* variables the smoke sets");
}

/**
 * Boot the compiled bundle as a separate process on `port`, with `extraEnv`
 * layered over the environment `environmentForBundle()` gives every bundle.
 * `extraEnv` is how the trusted-proxy steps flip the SAME bundle into proxy
 * mode (TRUSTED_PROXIES / TRUSTED_HOSTS / TRUSTED_PROXY_FORWARDED), and the
 * mail steps pin their own settings, for the lifetime of one test process — the
 * example-app's committed config and `.env` are never touched, so `voltis dev`
 * and manual runs always stay on the direct path. Polls until HTTP-ready;
 * fails loud (with the captured stdout/stderr) if the bundle never listens.
 */
async function bootBundle(
    stepLabel: string,
    port: number,
    extraEnv: Record<string, string>
): Promise<BundleProcess>
{
    log(stepLabel);

    const serverProcess = Bun.spawn(
        bundleCommandLine(),
        {
            cwd: exampleAppBasePath,
            env: environmentForBundle({
                APP_PORT: String(port),
                APP_HOSTNAME: "127.0.0.1",
                APP_URL: `http://127.0.0.1:${port}`,
                // The example-app's own .env can run it on the database
                // queue, which needs a queue worker this script never
                // starts, so it pins the sync connection its job and mail
                // steps depend on.
                QUEUE_CONNECTION: "sync",
                ...extraEnv,
            }),
            stdout: "pipe",
            stderr: "pipe",
        }
    );

    bootedServerProcesses.add(serverProcess);

    for (let attempt = 0; attempt < 20; attempt += 1)
    {
        await sleep(300);
        try
        {
            const response = await fetch(`http://127.0.0.1:${port}/`, {
                signal: AbortSignal.timeout(500),
                redirect: "manual",
            });

            if (response.status > 0)
            {
                return serverProcess;
            }
        }
        catch
        {
            // Server not ready yet.
        }
    }

    // The bundle is being abandoned, not graded: SIGKILL ends it now — a
    // bare kill() sends SIGTERM, which since the graceful-shutdown work
    // STARTS the app's shutdown sequence and would hold the pipe reads
    // below open for up to its 30s watchdog. The bounded collection means
    // even a wedged child cannot turn this clear failure into a stall.
    serverProcess.kill("SIGKILL");
    const { stdout, stderr } = await collectProcessOutputWithin(serverProcess, 5_000);
    const stdoutPreview = stdout.trim().length > 0 ? stdout.trim().slice(-4000) : "(empty)";
    const stderrPreview = stderr.trim().length > 0 ? stderr.trim().slice(-4000) : "(empty)";
    fail(
        `Bundle did not become HTTP-ready within 6 seconds on port ${port}. ` +
            "Common causes: the process bound a different port (e.g. config not loaded and defaulting to 80), " +
            "or boot failed before listen().\n\n" +
            "Last stdout (tail):\n" +
            stdoutPreview +
            "\n\nLast stderr (tail):\n" +
            stderrPreview
    );
}

/**
 * Stop a booted bundle with a real SIGTERM and hold it to the graceful
 * contract: the shutdown sequence runs to completion, the process exits 0
 * inside a bounded window, and the serve command's DI-attached
 * ShutdownConsoleReporter printed its shutdown-complete line. A
 * fire-and-forget kill() would stay green even if the compiled bundle's
 * teardown hung or crashed — awaiting the exit IS the check. Returns whether
 * the shutdown met the contract.
 *
 * Both output pipes are drained from the moment the signal is sent, so a
 * chatty teardown can never block on a full pipe, and the reads settle at
 * process EOF carrying everything the bundle wrote since boot.
 */
async function stopBundleGracefully(
    stepLabel: string,
    serverProcess: BundleProcess,
    requiredOutput: readonly RequiredOutputFragment[] = []
): Promise<boolean>
{
    log(stepLabel);

    const stdoutTextPromise = new Response(serverProcess.stdout).text();
    const stderrTextPromise = new Response(serverProcess.stderr).text();

    serverProcess.kill("SIGTERM");

    let exitDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
    let raceOutcome: number | "timed-out";

    try
    {
        raceOutcome = await Promise.race([
            serverProcess.exited,
            new Promise<"timed-out">((resolve) =>
            {
                exitDeadlineTimer = setTimeout(() => resolve("timed-out"), gracefulShutdownExitTimeoutMs);
            }),
        ]);
    }
    finally
    {
        if (exitDeadlineTimer !== null)
        {
            clearTimeout(exitDeadlineTimer);
        }
    }

    if (raceOutcome === "timed-out")
    {
        // The teardown is hung. Reclaim the child so the rest of the script
        // never races a zombie, then report with whatever output the bundle
        // managed to produce (the SIGKILL forces pipe EOF, settling both reads).
        serverProcess.kill("SIGKILL");
        const stdoutTail = (await stdoutTextPromise).trim();
        const stderrTail = (await stderrTextPromise).trim();
        console.error(
            `  FAIL [graceful shutdown]: bundle did not exit within ${gracefulShutdownExitTimeoutMs}ms of SIGTERM — ` +
                "the shutdown sequence hung in the compiled bundle.\n" +
                "  stdout (tail): " + (stdoutTail.length > 0 ? stdoutTail.slice(-4000) : "(empty)") + "\n" +
                "  stderr (tail): " + (stderrTail.length > 0 ? stderrTail.slice(-4000) : "(empty)")
        );
        return false;
    }

    const exitCode = raceOutcome;
    const stdoutText = await stdoutTextPromise;
    const stderrText = await stderrTextPromise;
    const combinedOutput = stdoutText + stderrText;

    let shutdownPassed = true;

    if (exitCode !== 0)
    {
        const signalSuffix = serverProcess.signalCode !== null ? ` (signal: ${serverProcess.signalCode})` : "";
        const stderrTail = stderrText.trim();
        console.error(
            `  FAIL [graceful shutdown]: expected exit code 0 after SIGTERM, got ${exitCode}${signalSuffix} — ` +
                "a failed or timed-out shutdown step exits 1; death by signal means the graceful handler never ran.\n" +
                "  stderr (tail): " + (stderrTail.length > 0 ? stderrTail.slice(-4000) : "(empty)")
        );
        shutdownPassed = false;
    }

    if (!combinedOutput.includes("Shutdown complete in "))
    {
        const stdoutTail = stdoutText.trim();
        console.error(
            "  FAIL [graceful shutdown]: output never carried the ShutdownConsoleReporter's " +
                "'Shutdown complete in …' line — the DI-attached reporter did not run to completion in the bundle.\n" +
                "  stdout (tail): " + (stdoutTail.length > 0 ? stdoutTail.slice(-4000) : "(empty)")
        );
        shutdownPassed = false;
    }

    if (shutdownPassed)
    {
        log("  PASS — graceful SIGTERM shutdown: exit 0 + shutdown-complete line");
    }

    let requiredOutputPassed = true;

    for (const { fragment, meaning, occurrences } of requiredOutput)
    {
        const timesCarried = combinedOutput.split(fragment).length - 1;

        if (occurrences === undefined && timesCarried === 0)
        {
            console.error(
                `  FAIL [bundle output]: the output never carried ${JSON.stringify(fragment)}, so ${meaning}.\n` +
                    "  stdout (tail): " + stdoutText.trim().slice(-4000)
            );
            requiredOutputPassed = false;
        }
        else if (occurrences !== undefined && timesCarried !== occurrences)
        {
            console.error(
                `  FAIL [bundle output]: the output carried ${JSON.stringify(fragment)} ${timesCarried} time(s), ` +
                    `where it must carry it exactly ${occurrences}, so ${meaning}.\n` +
                    "  stdout (tail): " + stdoutText.trim().slice(-4000)
            );
            requiredOutputPassed = false;
        }
    }

    if (requiredOutput.length > 0 && requiredOutputPassed)
    {
        log(`  PASS — the bundle's output carried each of the ${requiredOutput.length} expected log fragments`);
    }

    return shutdownPassed && requiredOutputPassed;
}

/**
 * Bounded post-kill output collection for FAILURE paths: wait for both
 * pipes to reach EOF, giving up after `timeoutMs` rather than letting a
 * wedged child turn a clear failure report into a stalled CI job. The
 * report matters more than completeness here.
 */
async function collectProcessOutputWithin(
    serverProcess: BundleProcess,
    timeoutMs: number
): Promise<{ stdout: string; stderr: string }>
{
    const outputPromise = Promise.all([
        new Response(serverProcess.stdout).text(),
        new Response(serverProcess.stderr).text(),
    ]).then(([stdout, stderr]) => ({ stdout: stdout, stderr: stderr }));

    let collectionDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

    try
    {
        return await Promise.race([
            outputPromise,
            new Promise<{ stdout: string; stderr: string }>((resolve) =>
            {
                collectionDeadlineTimer = setTimeout(
                    () => resolve({
                        stdout: `(output not captured within ${timeoutMs}ms)`,
                        stderr: `(output not captured within ${timeoutMs}ms)`,
                    }),
                    timeoutMs
                );
            }),
        ]);
    }
    finally
    {
        if (collectionDeadlineTimer !== null)
        {
            clearTimeout(collectionDeadlineTimer);
        }
    }
}

/**
 * Run a batch of smoke tests against an already-booted bundle on `port`,
 * logging each result in the standard `[e2e]   PASS — …` / `  FAIL [...]`
 * format. Returns whether every test in the batch passed.
 */
async function runSmokeBatch(
    stepLabel: string,
    tests: readonly SmokeTest[],
    port: number
): Promise<boolean>
{
    log(stepLabel);

    let allPassed = true;

    for (const smokeTest of tests)
    {
        try
        {
            const { status, body, headers } = await httpRequest(port, smokeTest.method, smokeTest.path, smokeTest.jsonBody, smokeTest.headers);

            if (status !== smokeTest.expectedStatus)
            {
                console.error(`  FAIL [${smokeTest.description}]: expected status ${smokeTest.expectedStatus}, got ${status}. Body: ${JSON.stringify(body)}`);
                allPassed = false;
                continue;
            }

            if (!smokeTest.bodyCheck(body))
            {
                console.error(`  FAIL [${smokeTest.description}]: body check failed. Body: ${JSON.stringify(body)}`);
                allPassed = false;
                continue;
            }

            if (smokeTest.headerCheck !== undefined && !smokeTest.headerCheck(headers))
            {
                const headerSnapshot = Object.fromEntries(headers.entries());
                console.error(`  FAIL [${smokeTest.description}]: header check failed. Headers: ${JSON.stringify(headerSnapshot)}`);
                allPassed = false;
                continue;
            }

            log(`  PASS — ${smokeTest.description}`);
        }
        catch (error)
        {
            console.error(`  FAIL [${smokeTest.description}]: ${error instanceof Error ? error.message : String(error)}`);
            allPassed = false;
        }
    }

    return allPassed;
}

/**
 * Signed-URL round-trip against the minified bundle — the headline guarantee of
 * the signed-URL feature, which the single-request declarative tests cannot
 * express. Fetches a freshly-generated signed URL from the showcase index, then
 * proves the full generate → sign → verify cycle:
 *   - the valid signed URL passes the `signed` middleware (200),
 *   - a tampered signature is rejected (403),
 *   - an unsigned request to the same route is rejected (403).
 */
async function runSignedUrlRoundTrip(port: number): Promise<boolean>
{
    log("Step 3b — signed-URL round-trip (generate -> verify -> reject)");

    const index = await httpRequest(port, "GET", "/links");
    const signedUrl = (index.body as Record<string, unknown> | undefined)?.["signedDownload"];

    if (typeof signedUrl !== "string")
    {
        console.error("  FAIL [signed round-trip]: the index did not return a signedDownload URL");
        return false;
    }

    // httpRequest takes a path; strip the origin. The signature is
    // host-independent, so the path + query verifies regardless of host/port.
    const signedPath = signedUrl.slice(`http://127.0.0.1:${port}`.length);

    const valid = await httpRequest(port, "GET", signedPath);
    const tampered = await httpRequest(port, "GET", `${signedPath}TAMPERED`);
    const unsigned = await httpRequest(port, "GET", "/links/download/report.pdf");

    let allPassed = true;

    if (valid.status === 200 && (valid.body as Record<string, unknown> | undefined)?.["file"] === "report.pdf")
    {
        log("  PASS — a valid signed URL passes the `signed` middleware (200)");
    }
    else
    {
        console.error(`  FAIL [signed valid]: expected 200 with file report.pdf, got ${valid.status}. Body: ${JSON.stringify(valid.body)}`);
        allPassed = false;
    }

    if (tampered.status === 403)
    {
        log("  PASS — a tampered signature is rejected (403)");
    }
    else
    {
        console.error(`  FAIL [signed tampered]: expected 403, got ${tampered.status}`);
        allPassed = false;
    }

    if (unsigned.status === 403)
    {
        log("  PASS — an unsigned request to the signed route is rejected (403)");
    }
    else
    {
        console.error(`  FAIL [signed unsigned]: expected 403, got ${unsigned.status}`);
        allPassed = false;
    }

    return allPassed;
}

/**
 * Bracket-notation input-expansion round-trip against the minified bundle — the
 * feature lets form bodies and query strings carry nested objects / arrays via
 * `user[name]` / `tags[]` keys, expanded by the framework's BracketKeyExpander
 * before a handler reads `request.body.all()` / `request.query.all()`. The
 * single-request declarative SmokeTest harness only speaks JSON bodies, so this
 * dedicated function uses raw `fetch` to exercise urlencoded form bodies and
 * query strings directly. It proves, end-to-end through `--minify`:
 *   - a urlencoded POST expands `user[name]` into a nested object and the
 *     repeated `tags[]` into a real array (insertion order preserved);
 *   - a GET query string expands `filter[status]` + repeated `sort[]` the
 *     same way (one engine, both inputs);
 *   - a key nesting deeper than the DEFAULT maxDepth (16 segments) is rejected
 *     with 400 `malformed_input` — proving the DoS depth guard survives
 *     minification at the realistic shipped limit, NOT a shrunk test config.
 */
async function runInputExpansionChecks(port: number): Promise<boolean>
{
    log("Step 3c — bracket-notation input expansion (form body, query string, depth guard)");

    let allPassed = true;

    // 1. urlencoded POST body: user[name]=Ada&tags[]=x&tags[]=y
    //    -> { user: { name: 'Ada' }, tags: ['x', 'y'] }
    const postResponse = await fetch(`http://127.0.0.1:${port}/_diagnostics/expand`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: "user[name]=Ada&tags[]=x&tags[]=y",
    });
    const postBody = (await postResponse.json()) as Record<string, unknown>;
    const echoedBody = postBody["body"] as Record<string, unknown> | undefined;
    const echoedUser = echoedBody?.["user"] as Record<string, unknown> | undefined;
    const echoedTags = echoedBody?.["tags"];

    if (
        postResponse.status === 200
        && echoedUser?.["name"] === "Ada"
        && Array.isArray(echoedTags)
        && echoedTags.length === 2
        && echoedTags[0] === "x"
        && echoedTags[1] === "y"
    )
    {
        log("  PASS — urlencoded POST 'user[name]=Ada&tags[]=x&tags[]=y' expands to { user: { name: 'Ada' }, tags: ['x','y'] }");
    }
    else
    {
        console.error(`  FAIL [expand POST body]: expected 200 with nested user + tags array, got ${postResponse.status}. Body: ${JSON.stringify(postBody)}`);
        allPassed = false;
    }

    // 2. GET query string: ?filter[status]=active&sort[]=a&sort[]=b
    //    -> { filter: { status: 'active' }, sort: ['a', 'b'] }
    const getResponse = await fetch(
        `http://127.0.0.1:${port}/_diagnostics/expand?filter[status]=active&sort[]=a&sort[]=b`,
        { method: "GET", headers: { Accept: "application/json" } }
    );
    const getBody = (await getResponse.json()) as Record<string, unknown>;
    const echoedQuery = getBody["query"] as Record<string, unknown> | undefined;
    const echoedFilter = echoedQuery?.["filter"] as Record<string, unknown> | undefined;
    const echoedSort = echoedQuery?.["sort"];

    if (
        getResponse.status === 200
        && echoedFilter?.["status"] === "active"
        && Array.isArray(echoedSort)
        && echoedSort.length === 2
        && echoedSort[0] === "a"
        && echoedSort[1] === "b"
    )
    {
        log("  PASS — GET '?filter[status]=active&sort[]=a&sort[]=b' expands to { filter: { status: 'active' }, sort: ['a','b'] }");
    }
    else
    {
        console.error(`  FAIL [expand GET query]: expected 200 with nested filter + sort array, got ${getResponse.status}. Body: ${JSON.stringify(getBody)}`);
        allPassed = false;
    }

    // 3. A key nesting deeper than the DEFAULT maxDepth (16) must be rejected
    //    with 400 malformed_input. Depth counts SEGMENTS: 'a' is 1, each '[n]'
    //    adds one, so 'a' + 16 bracket pairs = 17 segments > 16 -> rejected.
    //    This pins the DoS depth guard at the realistic shipped limit (config/http.ts
    //    keeps maxDepth at 16); it does NOT depend on a shrunk test config.
    const overDepthKey = "a" + "[b]".repeat(16);
    const depthResponse = await fetch(`http://127.0.0.1:${port}/_diagnostics/expand`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: `${overDepthKey}=v`,
    });
    const depthBody = (await depthResponse.json()) as Record<string, unknown>;

    if (depthResponse.status === 400 && depthBody["code"] === "malformed_input")
    {
        log("  PASS — a 17-segment key past the default maxDepth (16) is rejected 400 malformed_input (DoS guard survives minification)");
    }
    else
    {
        console.error(`  FAIL [expand depth guard]: expected 400 malformed_input, got ${depthResponse.status}. Body: ${JSON.stringify(depthBody)}`);
        allPassed = false;
    }

    return allPassed;
}

/**
 * Form-aware `request.validate()` round-trip against the minified bundle.
 * A urlencoded form post reaches a Form Request endpoint, and the framework's
 * schema-guided coercion turns the all-strings wire values into the schema's
 * types before validation. The coercer dispatches on field-class identity
 * (`NumberField`, `BooleanField`, nested `SchemaValidator`s, `ArrayField`s) —
 * exactly the reflection-adjacent shape that must survive identifier mangling,
 * which is why it gets a dedicated minify check. It proves, end-to-end
 * through `--minify`:
 *   - a form post validates instead of being refused as an unsupported media
 *     type, with `capacity=50` coerced from the wire string to the NUMBER 50;
 *   - coercion stays non-fixing: an unparseable `capacity=lots` is rejected
 *     with the validator's real 422, never silently repaired.
 */
async function runFormValidationChecks(port: number): Promise<boolean>
{
    log("Step 3d — form-aware validate() (schema-guided coercion, non-fixing rejection)");

    let allPassed = true;

    // 1. A urlencoded form post validates and coerces: capacity arrives as the
    //    wire string "50" and must reach the handler as the number 50.
    const formResponse = await fetch(`http://127.0.0.1:${port}/_diagnostics/validate-form`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: "title=Launch%20Party&capacity=50&startsAt=2026-05-09T12:00:00Z&endsAt=2026-05-09T14:00:00Z&tags[]=launch&tags[]=party",
    });
    const formBody = (await formResponse.json()) as Record<string, unknown>;
    const validated = formBody["data"] as Record<string, unknown> | undefined;
    const validatedTags = validated?.["tags"];

    if (
        formResponse.status === 200
        && validated?.["title"] === "Launch Party"
        && validated?.["capacity"] === 50
        && formBody["capacityType"] === "number"
        && Array.isArray(validatedTags)
        && validatedTags.length === 2
    )
    {
        log("  PASS — urlencoded form post validates via CreateEventRequest; capacity '50' coerced to the number 50");
    }
    else
    {
        console.error(`  FAIL [form validate]: expected 200 with coerced numeric capacity, got ${formResponse.status}. Body: ${JSON.stringify(formBody)}`);
        allPassed = false;
    }

    // 2. Non-fixing coercion: an unparseable capacity must surface as the
    //    validator's real 422, proving invalid input is never silently repaired.
    const invalidResponse = await fetch(`http://127.0.0.1:${port}/_diagnostics/validate-form`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: "title=Launch%20Party&capacity=lots&startsAt=2026-05-09T12:00:00Z&endsAt=2026-05-09T14:00:00Z",
    });
    const invalidBody = (await invalidResponse.json()) as Record<string, unknown>;

    if (invalidResponse.status === 422 && invalidBody["code"] === "validation_failed")
    {
        log("  PASS — unparseable 'capacity=lots' rejected 422 validation_failed (coercion is non-fixing)");
    }
    else
    {
        console.error(`  FAIL [form validate non-fixing]: expected 422 validation_failed, got ${invalidResponse.status}. Body: ${JSON.stringify(invalidBody)}`);
        allPassed = false;
    }

    return allPassed;
}

/**
 * Request-scoped facade isolation against the minified bundle — scenario 16.
 * Two sequential GETs to /calendar-request-scope: each response's three
 * tokens (curated static, current(), helper twin) must agree — one
 * CalendarVisit per request, memoised in the per-request store the kernel's
 * ambient frame carries — and the two responses' tokens must differ,
 * proving nothing leaked across requests through the process-wide slot.
 */
async function runRequestScopedFacadeCheck(port: number): Promise<boolean>
{
    log("Step 3e — request-scoped facade isolation (ambient request scope)");

    type VisitTokensBody = { firstToken?: unknown; secondToken?: unknown; helperToken?: unknown };

    const readVisitTokens = async (requestLabel: string): Promise<string | null> =>
    {
        const { status, body } = await httpRequest(port, "GET", "/calendar-request-scope");

        if (status !== 200)
        {
            console.error(`  FAIL [${requestLabel}]: expected status 200, got ${status}. Body: ${JSON.stringify(body)}`);
            return null;
        }

        const tokens = body as VisitTokensBody;

        if (typeof tokens.firstToken !== "string" || tokens.firstToken.length === 0)
        {
            console.error(`  FAIL [${requestLabel}]: no visit token produced. Body: ${JSON.stringify(body)}`);
            return null;
        }

        if (tokens.secondToken !== tokens.firstToken || tokens.helperToken !== tokens.firstToken)
        {
            console.error(
                `  FAIL [${requestLabel}]: the three access paths disagreed within one request — ` +
                `per-request memoisation broke. Body: ${JSON.stringify(body)}`
            );
            return null;
        }

        return tokens.firstToken;
    };

    const firstRequestToken = await readVisitTokens("first request — three access paths, one instance");
    const secondRequestToken = await readVisitTokens("second request — three access paths, one instance");

    if (firstRequestToken === null || secondRequestToken === null)
    {
        return false;
    }

    log("  PASS — within each request, curated static, current() and helper twin share one visit token");

    if (firstRequestToken === secondRequestToken)
    {
        console.error(
            "  FAIL [cross-request isolation]: two requests observed the SAME visit token — " +
            "request-scoped state leaked through the process-wide slot."
        );

        return false;
    }

    log("  PASS — two sequential requests observed distinct visit tokens (no cross-request leakage)");

    return true;
}

/**
 * A single GET to /database/wiring, which reads only state the boot
 * already assembled — no socket, so the check behaves identically on a
 * machine with Postgres running and one without.
 *
 * What a failure here means: the Database module's `registerFramework*`
 * calls, the `DB` facade slot, or the boot check did not survive
 * identifier mangling.
 */
async function runDatabaseWiringCheck(port: number): Promise<boolean>
{
    log("Step 3f — database wiring (DI registrations, facade slot and boot check, post-mangle)");

    type WiringBody = {
        connections?: unknown;
        bootCheck?: unknown;
        poolStats?: { write?: { size?: unknown; idle?: unknown; inUse?: unknown } | null };
    };

    const { status, body } = await httpRequest(port, "GET", "/database/wiring");

    if (status !== 200)
    {
        console.error(`  FAIL [database wiring]: expected status 200, got ${status}. Body: ${JSON.stringify(body)}`);
        return false;
    }

    const wiring = body as WiringBody;

    // The manager resolved through the facade slot and read the
    // validated config tree — both keyed by explicit string literals
    // a minifier cannot touch.
    if (Array.isArray(wiring.connections) === false || wiring.connections.includes("primary") === false)
    {
        console.error(
            "  FAIL [database wiring]: the manager did not report the configured 'primary' connection. " +
            `Body: ${JSON.stringify(body)}`
        );
        return false;
    }

    // config/database.ts declares bootCheck 'warn' over one connection,
    // so the recorded report is "checked" whether or not the target
    // answered — an unreachable server changes the outcome inside the
    // report, never the fact that boot() ran the check.
    if (wiring.bootCheck !== "checked")
    {
        console.error(
            `  FAIL [database wiring]: expected a recorded boot-check report of "checked", got ` +
            `${JSON.stringify(wiring.bootCheck)} — the module's boot() hook did not run.`
        );
        return false;
    }

    const writePoolStats = wiring.poolStats?.write;

    if (typeof writePoolStats?.size !== "number" || typeof writePoolStats.inUse !== "number")
    {
        console.error(
            "  FAIL [database wiring]: the default connection reported no write-pool counters — " +
            `the pool was never constructed. Body: ${JSON.stringify(body)}`
        );
        return false;
    }

    log("  PASS — manager, facade slot, boot-check report and pool counters all resolved post-mangle");

    return true;
}

async function runQueryBuilderCompileCheck(port: number): Promise<boolean>
{
    log("Step 3g — query builder compile (schema DSL, grammar, cursor decode and the request form's 400, post-mangle, socket-free)");

    type CompiledForm = { text?: unknown; parameters?: unknown };
    type CompileBody = {
        declarations?: { users?: { columns?: unknown } };
        read?: CompiledForm;
        upsert?: CompiledForm;
        cursorRejection?: unknown;
        requestCursorRejection?: unknown;
    };

    // `?after=` makes the probe also run the request form on the same
    // foreign cursor, so the reader, the exception class, its status
    // and code literals and the cause chain are all exercised in the
    // bundle.
    const { status, body } = await httpRequest(port, "GET", "/database/query-builder/compile?after=not-a-cursor");

    if (status !== 200)
    {
        console.error(`  FAIL [query builder compile]: expected status 200, got ${status}. Body: ${JSON.stringify(body)}`);
        return false;
    }

    const compile = body as CompileBody;

    // The declarations evaluated at module load and kept their column
    // keys — `table()` reads property names, never `.name`.
    const declaredColumns = compile.declarations?.users?.columns;

    if (Array.isArray(declaredColumns) === false || declaredColumns.includes("email") === false)
    {
        console.error(`  FAIL [query builder compile]: the users declaration lost its columns. Body: ${JSON.stringify(body)}`);
        return false;
    }

    // The joined read compiled through the grammar: a bound placeholder
    // for the where value and the internal `c0` projection alias.
    const readText = compile.read?.text;
    const readParameters = compile.read?.parameters;

    if (typeof readText !== "string" || readText.includes("$1") === false || readText.includes('"c0"') === false)
    {
        console.error(`  FAIL [query builder compile]: the read did not compile to a bound, aliased select. Body: ${JSON.stringify(body)}`);
        return false;
    }

    // Every placeholder in the text is a bound parameter, and nothing
    // more — the count is self-consistent, whatever the grammar binds.
    const placeholderCount = new Set(readText.match(/\$\d+/g) ?? []).size;

    if (Array.isArray(readParameters) === false || readParameters.length !== placeholderCount)
    {
        console.error(
            `  FAIL [query builder compile]: the read text carries ${placeholderCount} placeholder(s) but ` +
            `${Array.isArray(readParameters) ? readParameters.length : "no"} parameter(s). Body: ${JSON.stringify(body)}`
        );
        return false;
    }

    const upsertText = compile.upsert?.text;

    if (typeof upsertText !== "string" || upsertText.includes("on conflict") === false || upsertText.includes("excluded") === false)
    {
        console.error(`  FAIL [query builder compile]: the upsert did not compile its conflict arm. Body: ${JSON.stringify(body)}`);
        return false;
    }

    // The cursor decode ran before any socket: the container-resolved
    // codec and the error class both survived mangling, and the code
    // is the explicit literal the class carries.
    if (compile.cursorRejection !== "database-cursor-invalid")
    {
        console.error(
            `  FAIL [query builder compile]: expected the cursor decode to reject with "database-cursor-invalid", got ` +
            `${JSON.stringify(compile.cursorRejection)}. Body: ${JSON.stringify(body)}`
        );
        return false;
    }

    // The request form translated the same refusal to the client-facing
    // class: a 400 with its own code, and the codec's error as its cause
    // — the class, its literals and the cause chain all survived mangling.
    const expectedRequestRejection = { statusCode: 400, code: "invalid_cursor", cause: "database-cursor-invalid" };

    if (JSON.stringify(compile.requestCursorRejection) !== JSON.stringify(expectedRequestRejection))
    {
        console.error(
            `  FAIL [query builder compile]: expected the request form to reject with ` +
            `${JSON.stringify(expectedRequestRejection)}, got ${JSON.stringify(compile.requestCursorRejection)}. Body: ${JSON.stringify(body)}`
        );
        return false;
    }

    log("  PASS — declarations, grammar output, bind count, cursor decode and the request form's 400 all resolved post-mangle");

    return true;
}

/**
 * Two pings to `POST /activity/ping`, socket-free. Each must be heard by
 * every listener, in the order the Activity module registered them, and
 * each gets an id of its own.
 *
 * What a failure here means: the listener registry, the container's
 * resolution of a listener or subscriber class, or the walk from an
 * event's class to its base did not survive identifier mangling.
 */
async function runEventDispatchCheck(port: number): Promise<boolean>
{
    log("Step 3h — event dispatch (listener classes, subscriber and a base-class closure, post-mangle)");

    const expectedHeardBy = ["RecordPing", "AcknowledgePing", "ActivityAuditor", "ActivityEvent listener"];
    const pingIds: string[] = [];

    for (const pingLabel of ["first ping", "second ping"])
    {
        const { status, body } = await httpRequest(port, "POST", "/activity/ping");

        if (status !== 201)
        {
            console.error(`  FAIL [${pingLabel}]: expected status 201, got ${status}. Body: ${JSON.stringify(body)}`);
            return false;
        }

        const ping = body as { pingId?: unknown; heardBy?: unknown };

        if (typeof ping.pingId !== "string" || JSON.stringify(ping.heardBy) !== JSON.stringify(expectedHeardBy))
        {
            console.error(
                `  FAIL [${pingLabel}]: expected the ping heard by ${JSON.stringify(expectedHeardBy)}, in that order. ` +
                `Body: ${JSON.stringify(body)}`
            );
            return false;
        }

        pingIds.push(ping.pingId);
    }

    if (pingIds[0] === pingIds[1])
    {
        console.error(`  FAIL [event dispatch]: two pings reported the same id, ${pingIds[0]}.`);
        return false;
    }

    log("  PASS — each ping reached both listener classes, the subscriber and the base-class closure, in order");

    return true;
}

/**
 * Jobs and a queued listener under the sync driver, socket-free. Three
 * syncs: `google` runs, and its queued listener records it at
 * `GET /activity`; `outlook` is dropped by the job kernel's mapped handler;
 * `unavailable` fails on its one attempt and comes back as a 503.
 *
 * What a failure here means: a job or listener class did not resolve
 * through its class key, a job's injection broke, an exception lost its
 * class, or the job kernel's mapping did not survive identifier mangling.
 */
async function runJobCheck(port: number): Promise<boolean>
{
    log("Step 3i — jobs and a queued listener under the sync driver (class keys, injection, kernel mapping, post-mangle)");

    const synced = await httpRequest(port, "POST", "/api/calendar/sync/google");
    const syncedBody = synced.body as { queued?: unknown; provider?: unknown; connection?: unknown };

    if (synced.status !== 202 || syncedBody.queued !== "SyncCalendarJob" || syncedBody.connection !== "sync")
    {
        console.error(`  FAIL [google sync]: expected a 202 naming SyncCalendarJob on 'sync', got ${synced.status}. Body: ${JSON.stringify(synced.body)}`);
        return false;
    }

    const dropped = await httpRequest(port, "POST", "/api/calendar/sync/outlook");

    if (dropped.status !== 202)
    {
        console.error(
            `  FAIL [outlook sync]: expected a 202, the job dropped by the kernel's mapped handler, got ${dropped.status} — ` +
            `a 500 means the mapping was lost and the job failed. Body: ${JSON.stringify(dropped.body)}`
        );
        return false;
    }

    const unavailable = await httpRequest(port, "POST", "/api/calendar/sync/unavailable");
    const unavailableBody = unavailable.body as { error?: unknown };

    if (unavailable.status !== 503 || unavailableBody.error !== "calendar_provider_unavailable")
    {
        console.error(
            `  FAIL [unavailable sync]: expected the job's failure back as a 503 calendar_provider_unavailable, got ` +
            `${unavailable.status}. Body: ${JSON.stringify(unavailable.body)}`
        );
        return false;
    }

    const activity = await httpRequest(port, "GET", "/activity");
    const entries = ((activity.body as { data?: unknown }).data ?? []) as { kind?: unknown; subject?: unknown; heardBy?: unknown }[];
    const syncEntries = entries.filter((entry) => entry.kind === "calendar-synced");

    if (syncEntries.length !== 1 || syncEntries[0]?.subject !== "google" || syncEntries[0]?.heardBy !== "RecordCalendarSync")
    {
        console.error(
            "  FAIL [queued listener]: expected exactly one calendar-synced entry, for google, recorded by RecordCalendarSync. " +
            `Entries: ${JSON.stringify(syncEntries)}`
        );
        return false;
    }

    log("  PASS — the google sync ran and its queued listener recorded it, outlook was dropped, unavailable came back as a 503");

    return true;
}

/**
 * Views and the front-end build, through the minified bundle: a
 * server-rendered page, the Vue application's shell and the files it
 * names, the app's own error view, and the addresses that must not be
 * answered with a page or a file. Every request here is one that reads
 * no session, so the check behaves the same with no database.
 *
 * What a failure here means: a view did not render or lost its nonce,
 * the bundle did not find the front-end build's manifest, a built file
 * lost its cache header, the error view mapping did not survive
 * identifier mangling, or the fallback route answered a request that
 * was not for a page.
 */
async function runViewAndFrontEndBuildCheck(port: number): Promise<boolean>
{
    log("Step 3j — views and the front-end build (rendering, nonce, manifest, cached assets, error view, post-mangle)");

    const pageRequest = { Accept: "text/html" };
    const nonceInPolicy = (headers: Headers): string | null =>
    {
        return /'nonce-([^']+)'/.exec(headers.get("Content-Security-Policy") ?? "")?.[1] ?? null;
    };

    // A server-rendered view inside its layout.
    const home = await httpRequest(port, "GET", "/", undefined, pageRequest);
    const homeHtml = typeof home.body === "string" ? home.body : "";
    const homeNonce = nonceInPolicy(home.headers);

    if (home.status !== 200 || homeHtml.includes("<h1>Voltis example app</h1>") === false)
    {
        console.error(`  FAIL [home view]: expected the front page's view with status 200, got ${home.status}. Body: ${homeHtml.slice(0, 300)}`);
        return false;
    }

    if (homeNonce === null || homeHtml.includes(`<style nonce="${homeNonce}">`) === false)
    {
        console.error(
            "  FAIL [view nonce]: the layout's <style> tag must carry the nonce of the response's content security policy. " +
            `Policy: ${home.headers.get("Content-Security-Policy")}`
        );
        return false;
    }

    log("  PASS — GET / renders the view in its layout, its <style> tag carrying the policy's nonce");

    // The shell, with its asset tags read from the build's manifest.
    const shell = await httpRequest(port, "GET", "/_diagnostics/shell", undefined, pageRequest);
    const shellHtml = typeof shell.body === "string" ? shell.body : "";
    const shellNonce = nonceInPolicy(shell.headers);
    const scriptPath = /<script type="module" src="(\/build\/assets\/main-[A-Za-z0-9_-]+\.js)" nonce="([^"]+)"><\/script>/.exec(shellHtml);
    const stylesheetPath = /<link rel="stylesheet" href="(\/build\/assets\/main-[A-Za-z0-9_-]+\.css)" nonce="([^"]+)">/.exec(shellHtml);

    if (shell.status !== 200 || shellHtml.includes("<div id=\"app\"></div>") === false)
    {
        console.error(`  FAIL [shell]: expected the shell with status 200, got ${shell.status}. Body: ${shellHtml.slice(0, 300)}`);
        return false;
    }

    if (scriptPath === null || stylesheetPath === null)
    {
        console.error(
            "  FAIL [shell asset tags]: expected a hashed script and stylesheet under /build/assets/, read from the build's " +
            `manifest. Body: ${shellHtml.slice(0, 600)}`
        );
        return false;
    }

    if (shellNonce === null || scriptPath[2] !== shellNonce || stylesheetPath[2] !== shellNonce)
    {
        console.error("  FAIL [shell nonce]: the shell's asset tags must carry the nonce of the response's content security policy.");
        return false;
    }

    if (shellHtml.includes("csrf-token") || shell.headers.getSetCookie().length > 0)
    {
        console.error("  FAIL [shell session]: the shell outside the web group must write no CSRF token and set no cookie.");
        return false;
    }

    log("  PASS — GET /_diagnostics/shell names the build's hashed script and stylesheet, each with the nonce, and reads no session");

    // A built file: served from public/build, cacheable for a year, and
    // answering 304 to the ETag it was sent with.
    const builtScriptUrl = `http://127.0.0.1:${port}${scriptPath[1]}`;
    const builtScript = await fetch(builtScriptUrl);
    await builtScript.text();
    const builtScriptTag = builtScript.headers.get("ETag");

    if (
        builtScript.status !== 200
        || builtScript.headers.get("Cache-Control") !== "public, max-age=31536000, immutable"
        || (builtScript.headers.get("Content-Type") ?? "").startsWith("text/javascript") === false
        || builtScriptTag === null
    )
    {
        console.error(
            `  FAIL [built file]: expected ${scriptPath[1]} as JavaScript with a year's immutable caching and an ETag, got ` +
            `${builtScript.status}. Headers: ${JSON.stringify(Object.fromEntries(builtScript.headers.entries()))}`
        );
        return false;
    }

    const revalidated = await fetch(builtScriptUrl, { headers: { "If-None-Match": builtScriptTag } });
    await revalidated.text();

    if (revalidated.status !== 304)
    {
        console.error(`  FAIL [built file revalidation]: expected 304 to the file's own ETag, got ${revalidated.status}.`);
        return false;
    }

    log("  PASS — the built script is served with a year's immutable caching, and answers 304 to its own ETag");

    // The app's own 404 view, mapped by status in bootstrap/HttpKernel.ts.
    const errorPage = await httpRequest(port, "GET", "/error-404-demo", undefined, pageRequest);
    const errorHtml = typeof errorPage.body === "string" ? errorPage.body : "";

    if (
        errorPage.status !== 404
        // The page's own title, before the app's name, which APP_NAME sets.
        || errorHtml.includes("<title>Not found · ") === false
        || errorHtml.includes("<h1>Page not found</h1>") === false
    )
    {
        console.error(
            `  FAIL [error view]: expected the app's NotFoundView with status 404, got ${errorPage.status} — the built-in ` +
            `page here means the errorViews mapping was lost. Body: ${errorHtml.slice(0, 300)}`
        );
        return false;
    }

    log("  PASS — GET /error-404-demo renders the app's own 404 view");

    // What must not be answered with a page or a file.
    const missingData = await httpRequest(port, "GET", "/data/no-such-route", undefined, { Accept: "application/json" });

    if (missingData.status !== 404 || (missingData.body as { code?: unknown }).code !== "not_found")
    {
        console.error(
            `  FAIL [missing data route]: expected the JSON 404, never the fallback route's shell, got ${missingData.status}. ` +
            `Body: ${JSON.stringify(missingData.body).slice(0, 300)}`
        );
        return false;
    }

    const sourceFile = await httpRequest(port, "GET", "/modules/Calendar/CalendarModule.ts");
    const sourceFileBody = typeof sourceFile.body === "string" ? sourceFile.body : JSON.stringify(sourceFile.body);

    if (sourceFile.status !== 404 || sourceFileBody.includes("CalendarModule"))
    {
        console.error(`  FAIL [source file]: a path under modules/ must answer 404 and none of the file, got ${sourceFile.status}.`);
        return false;
    }

    const robots = await httpRequest(port, "GET", "/robots.txt");

    if (robots.status !== 200 || typeof robots.body !== "string" || robots.body.includes("User-agent: *") === false)
    {
        console.error(`  FAIL [public file]: expected public/robots.txt at /robots.txt, got ${robots.status}.`);
        return false;
    }

    log("  PASS — a missing /data route gets the JSON 404, a path under modules/ is not served, and public/robots.txt is");

    // The streaming demo's own entry: the build's manifest names its built
    // file, which the bundle serves from public/build. The demo's page is
    // not opened: its CSRF meta tag saves a session, which needs a
    // database. The shell above already shows a page writing an entry's
    // tags, read from the manifest, with the nonce.
    const buildManifest = JSON.parse(
        readFileSync(resolvePath(exampleAppBasePath, "public/build/.vite/manifest.json"), "utf-8")
    ) as Record<string, { readonly file?: unknown }>;
    const streamingEntryFile = buildManifest["modules/Streaming/resources/streaming-demo.ts"]?.file;

    if (typeof streamingEntryFile !== "string" || /^assets\/streaming-demo-[A-Za-z0-9_-]+\.js$/.test(streamingEntryFile) === false)
    {
        console.error(
            "  FAIL [streaming entry]: expected the build's manifest to name a hashed script under assets/ for " +
            `modules/Streaming/resources/streaming-demo.ts, got ${JSON.stringify(streamingEntryFile)}.`
        );
        return false;
    }

    const streamingEntry = await fetch(`http://127.0.0.1:${port}/build/${streamingEntryFile}`);
    const streamingEntryText = await streamingEntry.text();

    if (
        streamingEntry.status !== 200
        || streamingEntry.headers.get("Content-Type")?.startsWith("text/javascript") !== true
        || streamingEntryText.length === 0
    )
    {
        console.error(
            `  FAIL [streaming entry]: expected /build/${streamingEntryFile} served as a script with status 200, got ` +
            `${streamingEntry.status} as ${streamingEntry.headers.get("Content-Type")}.`
        );
        return false;
    }

    log("  PASS — the streaming demo's own entry, named in the build's manifest, is served from public/build");

    // No browser code in the server's bundle: a sentence from a Vue page,
    // and one from a class under a resources/ folder, which the class scan
    // would carry into the bundle if it read that folder, are each in
    // their source and in the browser's build, and nowhere in
    // dist/main.compiled.js.
    const browserOnlySentences: readonly (readonly [sourceFile: string, sentence: string])[] = [
        ["modules/Calendar/resources/pages/CalendarIndex.vue", "The events could not be loaded."],
        ["modules/Streaming/resources/StreamingDemoPage.ts", "The page has no csrf-token meta tag, so a POST would be sent without the CSRF token."],
    ];
    const builtBrowserFiles = [...new Bun.Glob("assets/*.js").scanSync(resolvePath(exampleAppBasePath, "public/build"))];
    const builtBrowserText = builtBrowserFiles
        .map((relativePath) => readFileSync(resolvePath(exampleAppBasePath, "public/build", relativePath), "utf-8"))
        .join("\n");
    const serverBundleText = await Bun.file(bundlePath).text();

    for (const [sourceFile, sentence] of browserOnlySentences)
    {
        if (readFileSync(resolvePath(exampleAppBasePath, sourceFile), "utf-8").includes(sentence) === false || builtBrowserText.includes(sentence) === false)
        {
            console.error(
                `  FAIL [browser build marker]: the sentence '${sentence}' must be in ${sourceFile} and in the browser's ` +
                "build for this check to mean anything; pick another sentence only that file holds."
            );
            return false;
        }

        if (serverBundleText.includes(sentence))
        {
            console.error(`  FAIL [server bundle]: dist/main.compiled.js holds '${sentence}', a sentence from ${sourceFile}.`);
            return false;
        }
    }

    log("  PASS — a sentence from a Vue page and one from a browser class are in the browser's build and not in the server's bundle");

    return true;
}

type RecordedMailOutcome = { readonly kind?: unknown; readonly subject?: unknown };

/**
 * Mail through the minified bundle, on the log mailer and the sync queue
 * connection, with no session saved and so no database: the demo page's
 * preview frame builds the mail with `preview()` and sends nothing, then
 * one route sends a mail and another queues one, which the sync
 * connection sends before the response. What each mail became is read at
 * `GET /activity`, where the app's own subscriber records each of the
 * Mail module's events; the stop that follows counts the log mailer's
 * lines in the bundle's output.
 *
 * What a failure here means: a mail class, its mail view, the controller
 * that injects `MailManager` or the log mailer did not survive identifier
 * mangling, a request sent a mail it should not have, a route sent no
 * mail or more than one, a request saved a session, or the Mail module's
 * events did not reach the app's subscriber.
 */
async function runMailFromBundleCheck(port: number): Promise<boolean>
{
    log("Step 11 — mail from the bundle on the log mailer (the preview frame sends nothing, each mail route sends one mail)");

    const recordedMailOutcomes = async (): Promise<readonly RecordedMailOutcome[]> =>
    {
        const activity = await httpRequest(port, "GET", "/activity");
        const entries = ((activity.body as { data?: unknown }).data ?? []) as RecordedMailOutcome[];

        return entries.filter((entry) => typeof entry.kind === "string" && entry.kind.startsWith("mail-"));
    };

    // The frame the demo page shows its mail's HTML body in, opened with no
    // session cookie: it builds the mail and saves no session.
    const previewFrame = await fetch(`http://127.0.0.1:${port}/mail-demo/preview`, { headers: { Accept: "text/html" }, redirect: "manual" });
    const previewHtml = await previewFrame.text();

    if (
        previewFrame.status !== 200
        || previewFrame.headers.get("Content-Security-Policy") !== "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
        || previewHtml.includes("Design review") === false
    )
    {
        console.error(
            `  FAIL [mail preview frame]: expected the mail's HTML body with the frame's own content security policy, got ` +
                `${previewFrame.status}. Policy: ${previewFrame.headers.get("Content-Security-Policy")}. Body: ${previewHtml.slice(0, 300)}`
        );
        return false;
    }

    if (previewFrame.headers.getSetCookie().length > 0)
    {
        console.error("  FAIL [mail preview session]: the preview frame must save no session, so it sets no cookie.");
        return false;
    }

    const outcomesAfterPreview = await recordedMailOutcomes();

    if (outcomesAfterPreview.length !== 0)
    {
        console.error(
            "  FAIL [mail preview]: building a preview must send nothing, but the app recorded these mail outcomes: " +
                JSON.stringify(outcomesAfterPreview)
        );
        return false;
    }

    log("  PASS — GET /mail-demo/preview shows the mail's HTML body, sends nothing and saves no session");

    // One mail sent now: the route answers with its message id, which the
    // app's subscriber records.
    const sent = await httpRequest(port, "POST", "/api/calendar/mail/reminder");
    const sentMessageId = (sent.body as { messageId?: unknown }).messageId;
    const outcomesAfterSending = await recordedMailOutcomes();

    if (
        sent.status !== 200
        || typeof sentMessageId !== "string"
        || sent.headers.getSetCookie().length > 0
        || outcomesAfterSending.length !== 1
        || outcomesAfterSending[0]?.kind !== "mail-sent"
        || outcomesAfterSending[0]?.subject !== sentMessageId
    )
    {
        console.error(
            "  FAIL [mail sent]: expected a 200 naming the message id the app's subscriber recorded for one sent mail, and no " +
                `cookie. Status: ${sent.status}. Body: ${JSON.stringify(sent.body)}. Outcomes: ${JSON.stringify(outcomesAfterSending)}`
        );
        return false;
    }

    log("  PASS — POST /api/calendar/mail/reminder sends one mail, whose message id the app's subscriber recorded");

    // One mail queued: on the sync connection it is sent before the route
    // answers.
    const queued = await httpRequest(port, "POST", "/api/calendar/mail/reminder/queued");
    const outcomesAfterQueueing = await recordedMailOutcomes();
    const outcomesOfQueuedMail = outcomesAfterQueueing.filter((outcome) => outcome.subject !== sentMessageId);

    if (
        queued.status !== 202
        || queued.headers.getSetCookie().length > 0
        || outcomesAfterQueueing.length !== 2
        || outcomesOfQueuedMail.length !== 1
        || outcomesOfQueuedMail[0]?.kind !== "mail-sent"
    )
    {
        console.error(
            "  FAIL [mail queued]: expected a 202, no cookie, and one more sent mail with an id of its own before the answer. " +
                `Status: ${queued.status}. Outcomes: ${JSON.stringify(outcomesAfterQueueing)}`
        );
        return false;
    }

    log("  PASS — POST /api/calendar/mail/reminder/queued sends one mail on the sync connection before it answers");

    return true;
}

/**
 * Run a dedicated check function with escape containment: a thrown error
 * (a fetch rejection, an unexpected body shape) is reported as that
 * check's failure instead of escaping to top level — where it would end
 * the script with the booted servers still listening on their fixed
 * ports, poisoning the next run.
 */
async function runCheckSafely(checkLabel: string, check: () => Promise<boolean>): Promise<boolean>
{
    try
    {
        return await check();
    }
    catch (error)
    {
        console.error(`  FAIL [${checkLabel}]: ${error instanceof Error ? error.message : String(error)}`);
        return false;
    }
}

// ---------------------------------------------------------------------------
// The environment every bundle starts from
// ---------------------------------------------------------------------------

const appFolderEnvironment = readAppFolderEnvironment();

await checkNoMailVariableReachesBundles();

// ---------------------------------------------------------------------------
// Step 1: build
// ---------------------------------------------------------------------------

log("Step 1 — running voltis build --minify");

const buildProcess = Bun.spawn(
    ["bun", voltisCliPath, "build", "--minify"],
    {
        cwd: exampleAppBasePath,
        stdout: "inherit",
        stderr: "inherit",
    }
);

const buildExitCode = await buildProcess.exited;

if (buildExitCode !== 0)
{
    fail(`voltis build exited with code ${buildExitCode}`);
}

log("Step 1 PASSED — build succeeded");

// ---------------------------------------------------------------------------
// Preflight: the example-app's instance lock must be free
// ---------------------------------------------------------------------------

// Every server this script boots (Steps 2-7 and 10 direct, Step 9 detached) claims
// the example-app's ONE instance identity — storage/framework/server.pid and
// the status heartbeat beside it. A live dev instance (`bun voltis serve` in
// another tab) already holds that lock, so Step 2 would only surface the
// contention as a ready-timeout plus a raw ServerAlreadyRunningError — and
// Step 9's pre-clean `server:stop` would stop the DEV server mid-run.
// Detect the contention up front through the bundle's own liveness logic
// (`server:status` exits 0 ONLY for a live instance — the not-running and
// stale-lock states both exit 1 and leave the lock claimable, as Step 9
// pins) and fail with the remedy instead.
log("Preflight — checking the example-app instance lock is free");

const preflightStatusProcess = Bun.spawn(
    bundleCommandLine("server:status", "--no-ansi"),
    {
        cwd: exampleAppBasePath,
        env: environmentForBundle({ APP_PORT: "0", APP_HOSTNAME: "127.0.0.1" }),
        stdout: "pipe",
        stderr: "pipe",
    }
);

const preflightStatusStdout = await new Response(preflightStatusProcess.stdout).text();
const preflightStatusExitCode = await preflightStatusProcess.exited;

if (preflightStatusExitCode === 0)
{
    // The status render is a full box — lift just the pid for the message
    // (digits only, so the interpolation is inherently terminal-safe).
    const livePidMatch = preflightStatusStdout.match(/pid (\d+)/);
    const livePidDetail = livePidMatch === null ? "" : ` (pid ${livePidMatch[1]})`;

    fail(
        `a live instance of the example-app${livePidDetail} holds the instance lock — probably a dev ` +
        "`bun voltis serve` in another tab. This script boots and manages its own instances of this app, " +
        "so the two cannot run side by side (Step 9's pre-clean server:stop would stop YOUR server). " +
        "Stop it first — Ctrl+C the serve tab, or `bun voltis server:stop` for a detached instance — " +
        "then re-run."
    );
}

log("Preflight PASSED — no live instance holds the lock");

const directSmokeTests: readonly SmokeTest[] = [
    {
        description: "GET /api/calendar/ returns 200 with route and message fields",
        method: "GET",
        path: "/api/calendar/",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["route"] === "calendar.index" && typeof record["message"] === "string";
        },
    },
    {
        description: "GET /api/calendar/:id returns 200 with route and id fields",
        method: "GET",
        path: "/api/calendar/42",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["route"] === "calendar.show" && record["id"] === "42";
        },
    },

    // Path params are URL-decoded before the handler sees them: "caf%C3%A9" on
    // the wire must reach the controller as "café". Proves the decode survives
    // the compiled/minified build end-to-end.
    {
        description: "GET /api/calendar/:id URL-decodes the path param (caf%C3%A9 → café)",
        method: "GET",
        path: "/api/calendar/caf%C3%A9",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["route"] === "calendar.show" && record["id"] === "café";
        },
    },

    // A malformed percent-escape in a path param is bad client input: it must
    // fail loud as a framework 400 (malformed_route_parameter), never crash as an
    // opaque 500 from an uncaught URIError, and never be silently repaired.
    {
        description: "GET /api/calendar/%ZZ (malformed encoding) returns 400 malformed_route_parameter, not a 500",
        method: "GET",
        path: "/api/calendar/%ZZ",
        // Ask for JSON so the framework's content-negotiated error renderer emits
        // the machine-readable body rather than the HTML fallback error page.
        headers: { Accept: "application/json" },
        expectedStatus: 400,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["code"] === "malformed_route_parameter";
        },
    },

    // An encoded path separator (%2F) in a single-segment param is rejected by
    // default — the decoded "/" is the traversal vector. Proves the secure
    // default and the UnsafeRouteParameterException render survive minification.
    {
        description: "GET /api/calendar/a%2Fb (encoded slash) returns 400 unsafe_route_parameter by default",
        method: "GET",
        path: "/api/calendar/a%2Fb",
        headers: { Accept: "application/json" },
        expectedStatus: 400,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["code"] === "unsafe_route_parameter";
        },
    },

    // Proves constructor-identity DI registration survives minification:
    // the controller's injected `GetEventsHandler` must actually resolve and
    // run for the deterministic stub events to surface in the response. If
    // the container looked things up by `.name` (mangled to `a`, `b`, ...)
    // the controller would either fail to construct or receive an empty
    // resolver, and `data` would not match the stub shape.
    {
        description: "GET /api/calendar/ exposes DI-resolved GetEventsHandler stub events in body.data",
        method: "GET",
        path: "/api/calendar/",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            const data = record["data"];

            if (!Array.isArray(data) || data.length !== 2)
            {
                return false;
            }

            const [firstEvent, secondEvent] = data as Array<Record<string, unknown>>;
            return firstEvent?.["id"] === "stub-1"
                && firstEvent?.["title"] === "Stub Event A"
                && secondEvent?.["id"] === "stub-2"
                && secondEvent?.["title"] === "Stub Event B";
        },
    },

    // Proves the validated env → module config() hook → global config tree
    // path survives minification. `maxEventsPerPage` is contributed by
    // `CalendarModule.config()` and read in the controller via
    // `config('calendar.maxEventsPerPage')`. If the config repository was
    // keyed off mangled class names, this lookup would return `undefined`
    // and the controller would fall back to the inline default — making
    // the failure mode of a broken config tree silent. Asserting the
    // module-contributed value is the only way to catch that regression.
    {
        description: "GET /api/calendar/ exposes config('calendar.maxEventsPerPage') in response body",
        method: "GET",
        path: "/api/calendar/",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["maxEventsPerPage"] === 100;
        },
    },

    // Proves prototype-chain exception dispatch + per-controller
    // `static exceptionHandler = ...` inheritance survive minification.
    // `CalendarController.show('missing')` calls `this.notFound(...)`,
    // which throws a `NotFoundException`. The custom
    // `CalendarControllerExceptionHandler.render()` matches on
    // `instanceof NotFoundException` and emits a calendar-specific 404
    // shape. If the static binding lookup or the instanceof chain were
    // tied to `.name`, the framework default would render a generic 404
    // instead — caught here by the assertion on `error: 'calendar_not_found'`.
    {
        description: "GET /api/calendar/missing dispatches to CalendarControllerExceptionHandler.render() (custom 404)",
        method: "GET",
        path: "/api/calendar/missing",
        expectedStatus: 404,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["error"] === "calendar_not_found"
                && typeof record["message"] === "string"
                && (record["message"] as string).includes("missing");
        },
    },

    // Proves validation schema field discovery + ValidationException → 422
    // mapping survive minification. `CreateEventRequest.schema()` declares
    // `title`, `startsAt`, `endsAt` as required; sending `{}` must produce a
    // 422 with a per-field error map. If schema field iteration relied on
    // class names or constructor identities that the minifier collapsed,
    // either fewer fields would report errors or the exception would not be
    // mapped to 422 at the HTTP boundary at all. The map is read from
    // `errors`, the key the framework's own 422 uses and the app's
    // ValidationExceptionHandler keeps, since that is where voltis/client
    // reads a failed validation's messages from.
    {
        description: "POST /api/calendar/ with invalid body returns 422 with field errors map",
        method: "POST",
        path: "/api/calendar/",
        jsonBody: {},
        expectedStatus: 422,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            const fields = record["errors"];

            if (typeof fields !== "object" || fields === null)
            {
                return false;
            }

            const fieldMap = fields as Record<string, unknown>;
            const titleErrors = fieldMap["title"];
            const startsAtErrors = fieldMap["startsAt"];
            const endsAtErrors = fieldMap["endsAt"];

            return record["code"] === "validation_failed"
                && Array.isArray(titleErrors) && titleErrors.length > 0
                && Array.isArray(startsAtErrors) && startsAtErrors.length > 0
                && Array.isArray(endsAtErrors) && endsAtErrors.length > 0;
        },
    },

    // Advanced: proves parameterised middleware (`.with(...)`) AND nested
    // middleware-group composition both survive minification.
    //
    // `GET /api/calendar/export` runs through this stack:
    //   - group middleware `HttpGroup.Api`        → holds no middleware
    //   - group middleware `CalendarAdmin`        → expands to `[HttpGroup.Web, CalendarAdminMiddleware]`
    //                                                  → SessionMiddleware (the request sends no
    //                                                    session cookie, so it starts an empty
    //                                                    session and runs no query: this smoke
    //                                                    has no database)
    //                                                  → VerifyCsrfTokenMiddleware (passes a GET)
    //                                                  → CalendarAdminMiddleware (sets X-Calendar-Admin)
    //   - route-level     `CalendarThrottleMiddleware.with(5, '1h')`  → sets X-Calendar-Throttle: 5/1h
    //
    // The route-level `.with(5, '1h')` is the genuinely minify-sensitive piece:
    // it constructs a parameter-bound middleware variant at boot time and binds
    // (5, '1h') as the runtime args passed to `handle(context, next, limit, window)`.
    // If the binding were keyed off `.name` (mangled), or the parameterised
    // subclass identity collapsed onto the base class, the handler would see
    // the defaults (60, '1m') and emit `X-Calendar-Throttle: 60/1m`. Asserting
    // the exact `5/1h` value catches that regression.
    //
    // The X-Calendar-Admin assertion is the companion proof: it confirms that
    // the composed group `CalendarAdmin = [HttpGroup.Web, CalendarAdminMiddleware]`
    // was correctly expanded under minification — if group resolution were
    // tied to mangled identifiers, CalendarAdminMiddleware would not run and
    // the header would be absent.
    {
        description: "GET /api/calendar/export honours .with(5, '1h') route-level params and composed CalendarAdmin group",
        method: "GET",
        path: "/api/calendar/export",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["route"] === "calendar.index";
        },
        headerCheck: (headers) =>
        {
            return headers.get("X-Calendar-Throttle") === "5/1h"
                && headers.get("X-Calendar-Admin") === "true";
        },
    },

    // The session in the bundle: the same route runs the session middleware,
    // and a visitor who sends no session cookie and only reads gets an empty
    // session, no cookie and no query (this smoke has no database, so a
    // query would fail the request). Its response has no Cache-Control of
    // its own, so it leaves with the private default no shared cache stores.
    {
        description: "GET /api/calendar/export with no session cookie sets none and leaves private, no-cache",
        method: "GET",
        path: "/api/calendar/export",
        expectedStatus: 200,
        bodyCheck: (body) => typeof body === "object" && body !== null,
        headerCheck: (headers) =>
        {
            return headers.get("Cache-Control") === "private, no-cache"
                && headers.getSetCookie().length === 0;
        },
    },

    // A response that sets cookies is never one a shared cache may store,
    // whatever cache header it carried: the cookie demo's three cookies
    // leave on a private response.
    {
        description: "GET /cookie-demo sets its cookies on a private response",
        method: "GET",
        path: "/cookie-demo",
        expectedStatus: 200,
        bodyCheck: (body) => typeof body === "object" && body !== null,
        headerCheck: (headers) =>
        {
            return headers.getSetCookie().length === 3
                && (headers.get("Cache-Control") ?? "").startsWith("private");
        },
    },

    // Proves the whole `voltis/hashing` surface survives minification:
    //   - `Hash.make` produced an `$argon2id$` PHC string (the default
    //     driver was correctly looked up by HashAlgorithm token, not
    //     by mangled class name).
    //   - `Hash.verify` round-trips positive AND negative inputs (the
    //     parser-based algorithm dispatch picked the right driver
    //     from the PHC prefix even with mangled class identifiers).
    //   - `Hash.inspect` parsed the PHC string back to the typed
    //     `argon2id` algorithm tag (the discriminated-union narrowing
    //     survives bundling).
    //   - `Hash.driver(HashAlgorithm.Bcrypt)` resolves the explicit
    //     non-default driver — proves the registry key is the string
    //     literal `"bcrypt"` and not a class-name-derived value.
    //   - `Hasher.sha256("smoke")` emits the canonical hex digest
    //     `04d588cb41b8022d1233924f0fe8280d9e2bb92cdc81658eb102ef9c42fc9452`
    //     — pinning the bytes catches a regression where the digest
    //     path silently swapped algorithms during minification.
    //     (Reproducible: `printf '%s' smoke | shasum -a 256`.)
    //   - Token generation + timing-safe verify works end-to-end.
    //   - BLAKE3 (the @noble/hashes-routed path) is reachable from
    //     the bundled output.
    {
        description: "GET /api/calendar/hashing-smoke — full voltis/hashing surface survives minification",
        method: "GET",
        path: "/api/calendar/hashing-smoke",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            if (record["route"] !== "calendar.hashing-smoke")
            {
                return false;
            }

            const hash = record["hash"] as Record<string, unknown> | undefined;
            const hasher = record["hasher"] as Record<string, unknown> | undefined;
            if (hash === undefined || hasher === undefined)
            {
                return false;
            }

            const passwordHashOk =
                hash["algorithmPrefix"] === true
                && hash["verifyPositive"] === true
                && hash["verifyNegative"] === false
                && hash["inspectAlgorithm"] === "argon2id"
                && hash["needsRehash"] === false
                && hash["bcryptDriverDispatch"] === "bcrypt";

            const expectedSha256 = "04d588cb41b8022d1233924f0fe8280d9e2bb92cdc81658eb102ef9c42fc9452";
            const expectedBlake3 = "1a33b06ea45e7012643bbdb22e58add6a60b2b2028c23e1e73b36e9b3cfa12ac";

            const token = hasher["token"] as Record<string, unknown> | undefined;

            const hasherOk =
                hasher["sha256"] === expectedSha256
                && hasher["blake3"] === expectedBlake3
                && hasher["hmacSha512Length"] === 128
                && hasher["randomBytesLength"] === 16
                && hasher["randomStringLength"] === 22 // 16 bytes -> 22 base64url chars (no padding)
                && typeof hasher["uuid"] === "string"
                && (hasher["uuid"] as string).length === 36
                && token !== undefined
                && token["tokenLength"] === 43
                && token["verifyPositive"] === true
                && token["verifyNegative"] === false;

            return passwordHashOk && hasherOk;
        },
    },

    // Proves the slot-backed facade pattern survives minification end-to-end.
    // `/calendar-facade-demo` reaches GetEventsHandler three ways — the
    // Calendar facade's static `events()`, the argument-translating
    // `eventsBetween()` curated static, and the `calendar()` helper twin —
    // all delegating through a `GlobalServiceSlot` bound in
    // CalendarModule.boot(). The slot key and labels are explicit string
    // literals, so if the bundled Symbol.for slot broke under mangling (or
    // the boot-time bind never ran in the compiled module graph), the facade
    // would throw GlobalServiceNotBoundError and this request would 500
    // instead of returning the handler's deterministic stub payload on
    // every path.
    {
        description: "GET /calendar-facade-demo — slot-backed facade and helper twin reach the boot-bound service under minification",
        method: "GET",
        path: "/calendar-facade-demo",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;

            const stubPayloadIsIntact = (events: unknown): boolean =>
            {
                if (!Array.isArray(events) || events.length !== 2)
                {
                    return false;
                }
                const firstEvent = events[0] as Record<string, unknown>;
                return firstEvent["id"] === "stub-1" && firstEvent["title"] === "Stub Event A";
            };

            // viaCuratedStaticNarrow pins the argument-translating static:
            // eventsBetween('2026-06-02' →) reaches the handler as a real
            // range filter, so exactly the second stub event returns — an
            // eventsBetween that ignored its arguments (or a curated
            // static quietly aliased to events()) would return both events
            // and fail here.
            const narrowedEvents = record["viaCuratedStaticNarrow"];
            const narrowedToSecondEvent =
                Array.isArray(narrowedEvents)
                && narrowedEvents.length === 1
                && (narrowedEvents[0] as Record<string, unknown>)["id"] === "stub-2";

            // instanceShared is the singleton-registration pin: without
            // container.singleton(GetEventsHandler, ...) the facade's
            // bound instance and a container resolution silently diverge
            // — invisible to every other assertion while the repository
            // methods return stub data.
            return stubPayloadIsIntact(record["viaFacade"])
                && stubPayloadIsIntact(record["viaCuratedStatic"])
                && stubPayloadIsIntact(record["viaHelper"])
                && narrowedToSecondEvent
                && record["instanceShared"] === true;
        },
    },

    // Proves content negotiation survives minification, end-to-end through the
    // bundled kernel. `GET /negotiated` registers a `context.respondTo({...})`
    // with json (first), html, then xml branches. Sending `Accept:
    // application/xml` must select the XML branch — the THIRD, non-default one
    // — purely from the Accept header. This is the load-bearing assertion: if
    // the negotiation engine regressed under minification (e.g. `MediaType`
    // matching collapsed onto mangled identifiers, or `prefers()` fell back to
    // the first offered representation), the request would receive the default
    // JSON branch instead and the XML element checks below would fail. The body
    // also proves the bundled XML engine still serialises an object — including
    // array expansion (`tags` -> repeated `<tags>` elements) — under `--minify`.
    {
        description: "GET /negotiated with Accept: application/xml selects the non-default XML branch and serialises through the bundled XML engine",
        method: "GET",
        path: "/negotiated",
        headers: { Accept: "application/xml" },
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "string")
            {
                return false;
            }

            return body.includes("<article>")
                && body.includes("<title>Content negotiation in Voltis</title>")
                && body.includes("<tags>http</tags>");
        },
        headerCheck: (headers) =>
        {
            const contentType = headers.get("Content-Type");
            return contentType !== null && contentType.startsWith("application/xml");
        },
    },

    // Proves the request-body size cap survives minification end-to-end.
    // `/body-limit-demo` declares `.maxBodySize(ByteSize.kibibytes(1))` — a
    // route override far BELOW the global 16 MiB — so this 413 can only come
    // from the per-route metadata surviving the bundle: if the override were
    // lost under mangling, the ~2 KiB body would sail through the 16 MiB
    // global and return 200. The body assertions pin the framework's own
    // negotiated rejection (code `payload_too_large`, the 1024-byte limit in
    // the message), proving `PayloadTooLargeException` constructed, dispatched
    // through the exception pipeline's instanceof chain, and rendered as JSON
    // after identifier mangling.
    {
        description: "POST /body-limit-demo over its 1 KiB route cap returns the framework 413 payload_too_large",
        method: "POST",
        path: "/body-limit-demo",
        jsonBody: { padding: "a".repeat(2048) },
        headers: { Accept: "application/json" },
        expectedStatus: 413,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["code"] === "payload_too_large"
                && typeof record["message"] === "string"
                && (record["message"] as string).startsWith("413 ")
                && (record["message"] as string).includes("1024-byte limit");
        },
    },

    // The companion under-cap case: the same route must still read a small
    // body and respond 200 — the cap rejects oversized payloads without
    // false-positives. `{"note":"small"}` is exactly 16 bytes once
    // serialised, so the echoed count is pinned rather than range-checked.
    {
        description: "POST /body-limit-demo under the cap reads the body and returns 200 with the byte count",
        method: "POST",
        path: "/body-limit-demo",
        jsonBody: { note: "small" },
        headers: { Accept: "application/json" },
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            return (body as Record<string, unknown>)["receivedBytes"] === 16;
        },
    },

    // Trusted-proxy SAFE-BY-DEFAULT — in direct-connection mode (the example-app's
    // default, no TRUSTED_PROXIES) a spoofed `X-Forwarded-*` MUST be ignored: the
    // ForwardedHeaderResolver is wired through the minified bundle, but the trust
    // gate stays shut, so the client IP is the socket peer and the scheme / host
    // are the request's own. This is the headline guarantee — that the feature
    // ships SAFE by default through a real, minified server.
    {
        description: "GET /_diagnostics/request (direct mode) ignores a spoofed X-Forwarded-* — clientIp is the socket peer, scheme stays http",
        method: "GET",
        path: "/_diagnostics/request",
        headers: { "X-Forwarded-For": "1.2.3.4", "X-Forwarded-Proto": "https", "X-Forwarded-Host": "evil.example.com" },
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["clientIp"] === record["rawIp"]   // direct mode: client == socket peer
                && record["clientIp"] !== "1.2.3.4"          // spoofed X-Forwarded-For ignored
                && record["scheme"] === "http"               // spoofed X-Forwarded-Proto ignored
                && record["host"] !== "evil.example.com";    // spoofed X-Forwarded-Host ignored
        },
    },

    // Proves the default security response headers survive minification,
    // end-to-end through the bundled kernel. The SecurityHeaderStamper is a
    // framework singleton registered under an explicit typeName and threaded
    // SystemKernel -> ServerManager -> HttpServer -> HttpKernel; a broken
    // registration or threading has NO error path — the finalisation stamp
    // would just silently vanish — so asserting the headers on the wire is
    // the only way to catch it. The example-app's `securityHeaders` block
    // configures Permissions-Policy (owned by the next case) and a content
    // security policy (owned by the views check, Step 3j) on top of the
    // defaults, so the four families asserted here carry their zero-config
    // values; HSTS must stay ABSENT in direct mode over plain HTTP
    // (`request.secure()` is false, and browsers ignore HSTS over HTTP anyway).
    {
        description: "GET /api/calendar/ carries the zero-config security-header defaults through the compiled bundle (no HSTS over plain HTTP)",
        method: "GET",
        path: "/api/calendar/",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            return (body as Record<string, unknown>)["route"] === "calendar.index";
        },
        headerCheck: (headers) =>
        {
            return headers.get("X-Content-Type-Options") === "nosniff"
                && headers.get("X-Frame-Options") === "SAMEORIGIN"
                && headers.get("Referrer-Policy") === "strict-origin-when-cross-origin"
                && headers.get("X-XSS-Protection") === "0"
                && headers.get("Strict-Transport-Security") === null;
        },
    },

    // Proves the CONFIGURED security-header policy — not merely the built-in
    // defaults — crossed config -> DI registration -> SystemKernel resolve ->
    // kernel stamp through the minified bundle. The previous case cannot see
    // that leg: SystemKernel silently falls back to the DEFAULT policy when
    // the container resolve comes up empty, and in the four headers that
    // case reads the fallback's output is byte-identical to a healthy boot.
    // Permissions-Policy is the discriminator because it is OFF by default —
    // the fallback can never emit it, so its exact configured value on the
    // wire proves the resolve leg held. The expected string is pinned
    // verbatim against config/http.ts's `securityHeaders.permissionsPolicy`.
    {
        description: "GET /api/calendar/ carries the app's configured Permissions-Policy — a header the silent default-policy fallback can never emit",
        method: "GET",
        path: "/api/calendar/",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            return (body as Record<string, unknown>)["route"] === "calendar.index";
        },
        headerCheck: (headers) =>
        {
            return headers.get("Permissions-Policy") === "camera=(), microphone=(), geolocation=()";
        },
    },

    // Proves URL generation survives minification (the `Links` showcase module).
    // The base is this process's APP_URL (set by bootBundle to the direct port),
    // so the absolute URLs are pinned exactly: named-route generation
    // (`route`/`relative`), a controller-action URL (`action`, resolved from the
    // action reference — its method-name lookup must survive mangling), and a
    // signed URL carrying a `vs1.` token. If the reverse-route registry, the
    // materialiser, or the action index keyed off mangled identifiers, these
    // would be wrong or missing.
    {
        description: "GET /links generates named-route, controller-action, and signed URLs",
        method: "GET",
        path: "/links",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            const base = `http://127.0.0.1:${directPort}`;
            return record["route"] === `${base}/links/profile/42`
                && record["relative"] === "/links/profile/42"
                && record["action"] === `${base}/links/profile/7`
                && typeof record["signedDownload"] === "string"
                && (record["signedDownload"] as string).startsWith(`${base}/links/download/report.pdf?signature=vs1.`);
        },
    },

    // Proves `context.redirect.route(...)` works through the minified bundle: the
    // UrlGenerator is threaded into the per-request Context, materialises the
    // named route, and the 302 `Location` resolves to it (the fetch client
    // follows the redirect to the dashboard handler's 200 response).
    {
        description: "GET /links/go redirects to the named links.dashboard route",
        method: "GET",
        path: "/links/go",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            return (body as Record<string, unknown>)["route"] === "links.dashboard";
        },
    },

    // Proves the full streaming chain survives the minified bundle: server
    // closure -> kernel -> stream engine -> SSE writer -> serialiser -> wire.
    // The feed is finite (five events then `done`), so buffering the whole
    // body is a bounded ~2s read; the assertions pin the proxy-safe preset
    // headers and the WHATWG frames the compiled serialiser emitted. This is
    // the one tier that exercises streaming in production form — unit,
    // integration, and feature tests all run from source in dev mode.
    {
        description: "GET /streaming/events streams the full SSE feed with proxy-safe headers through the compiled bundle",
        method: "GET",
        path: "/streaming/events",
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "string")
            {
                return false;
            }

            return body.includes(": fresh connection")
                && body.includes("event: feed")
                && body.includes("id: 1")
                && body.includes("retry: 750")
                && body.includes('data: {"entry":"first entry"}')
                && body.includes("event: done")
                && body.includes("data: end of feed");
        },
        headerCheck: (headers) =>
        {
            return (headers.get("Content-Type") ?? "").startsWith("text/event-stream")
                && (headers.get("Cache-Control") ?? "").includes("no-transform")
                && headers.get("X-Accel-Buffering") === "no";
        },
    },

    // Proves the inbound streaming chain survives the minified bundle:
    // fetch closure -> kernel body-limit arming -> request.bodyStream() ->
    // guarded per-chunk relay -> handler summary. The route reports exactly
    // how many bytes it consumed off the wire, so the check pins that the
    // compiled reader observed the full payload byte-for-byte.
    {
        description: "POST /streaming/upload consumes the request body through request.bodyStream() in the compiled bundle",
        method: "POST",
        path: "/streaming/upload",
        jsonBody: { upload: "streamed-through-the-compiled-bundle" },
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }

            const record = body as Record<string, unknown>;
            const sentBytes = Buffer.byteLength(
                JSON.stringify({ upload: "streamed-through-the-compiled-bundle" }),
                "utf8"
            );

            return record["receivedBytes"] === sentBytes
                && typeof record["chunkCount"] === "number"
                && (record["chunkCount"] as number) >= 1;
        },
    },
];

// Trusted-proxy smoke tests run against a SEPARATE bundle process booted with
// TRUSTED_PROXIES / TRUSTED_HOSTS env vars (Steps 4–7). Those env vars exist
// only inside the spawned test process — the example-app's own config/.env are
// never modified — so `voltis dev` and manual runs always stay on the direct
// path. `127.0.0.1` is in the host allowlist so the readiness probe and the
// resolve case pass; `evil.com` is not, so the firewall case is meaningful.
const proxyXForwardedTests: readonly SmokeTest[] = [
    {
        description: "GET /_diagnostics/request behind a trusted proxy resolves X-Forwarded-For / -Proto / -Host",
        method: "GET",
        path: "/_diagnostics/request",
        headers: {
            Accept: "application/json",
            "X-Forwarded-For": "203.0.113.9",
            "X-Forwarded-Proto": "https",
            "X-Forwarded-Host": "shop.example.com",
        },
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            const record = body as Record<string, unknown>;
            return record["clientIp"] === "203.0.113.9"
                && record["scheme"] === "https"
                && record["secure"] === true
                && record["host"] === "shop.example.com"
                && typeof record["full"] === "string"
                && (record["full"] as string).startsWith("https://shop.example.com");
        },
    },

    // Proves the HSTS emission gate end-to-end through the minified bundle in
    // the deployment shape Voltis targets: TLS terminated at a reverse proxy,
    // the app on plain HTTP behind it. With the peer trusted, the forwarded
    // `https` makes `request.secure()` true and the finalisation stamp emits
    // the app's opted-in HSTS policy — HSTS is off framework-wide until
    // enabled, so the header only reaches the wire if the whole config ->
    // normaliser -> stamper -> kernel chain survived mangling. The
    // direct-mode batch pins the counterpart (no HSTS without a trusted
    // proxy), so together they prove the gate, not just the value.
    {
        description: "GET /_diagnostics/request behind a trusted proxy with X-Forwarded-Proto https emits the app's opted-in HSTS header",
        method: "GET",
        path: "/_diagnostics/request",
        headers: {
            Accept: "application/json",
            "X-Forwarded-For": "203.0.113.9",
            "X-Forwarded-Proto": "https",
            "X-Forwarded-Host": "shop.example.com",
        },
        expectedStatus: 200,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            return (body as Record<string, unknown>)["secure"] === true;
        },
        headerCheck: (headers) =>
        {
            return headers.get("Strict-Transport-Security") === "max-age=31536000; includeSubDomains";
        },
    },
    {
        description: "GET /_diagnostics/request with a non-allowlisted X-Forwarded-Host -> 400 untrusted_host (host firewall)",
        method: "GET",
        path: "/_diagnostics/request",
        headers: { Accept: "application/json", "X-Forwarded-Host": "evil.com" },
        expectedStatus: 400,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            return (body as Record<string, unknown>)["code"] === "untrusted_host";
        },
    },
];

const proxyForwardedTests: readonly SmokeTest[] = [
    {
        description: "GET /_diagnostics/request with both RFC 7239 Forwarded and legacy X-Forwarded-For -> 400 conflicting_forwarded_headers",
        method: "GET",
        path: "/_diagnostics/request",
        headers: {
            Accept: "application/json",
            Forwarded: "for=203.0.113.9;proto=https;host=shop.example.com",
            "X-Forwarded-For": "203.0.113.9",
        },
        expectedStatus: 400,
        bodyCheck: (body) =>
        {
            if (typeof body !== "object" || body === null)
            {
                return false;
            }
            return (body as Record<string, unknown>)["code"] === "conflicting_forwarded_headers";
        },
    },
];

// ---------------------------------------------------------------------------
// Steps 2–3: direct connection (the example-app's default mode)
// ---------------------------------------------------------------------------

const directServer = await bootBundle(
    `Step 2 — booting compiled bundle (direct connection) on port ${directPort}`,
    directPort,
    {}
);

log("Step 2 PASSED — bundle booted");

const directBatchPassed = await runSmokeBatch(
    "Step 3 — running HTTP smoke tests (direct connection)",
    directSmokeTests,
    directPort
);

const signedRoundTripPassed = await runCheckSafely("signed-URL round-trip", () => runSignedUrlRoundTrip(directPort));

const inputExpansionPassed = await runCheckSafely("input expansion", () => runInputExpansionChecks(directPort));

const formValidationPassed = await runCheckSafely("form validation", () => runFormValidationChecks(directPort));

const requestScopePassed = await runCheckSafely(
    "request-scoped facade isolation",
    () => runRequestScopedFacadeCheck(directPort)
);

const databaseWiringPassed = await runCheckSafely("database wiring", () => runDatabaseWiringCheck(directPort));

const queryBuilderCompilePassed = await runCheckSafely(
    "query builder compile",
    () => runQueryBuilderCompileCheck(directPort)
);

const eventDispatchPassed = await runCheckSafely("event dispatch", () => runEventDispatchCheck(directPort));

const jobPassed = await runCheckSafely("jobs", () => runJobCheck(directPort));

const viewsPassed = await runCheckSafely(
    "views and the front-end build",
    () => runViewAndFrontEndBuildCheck(directPort)
);

const directPassed = directBatchPassed && signedRoundTripPassed && inputExpansionPassed && formValidationPassed
    && requestScopePassed && databaseWiringPassed && queryBuilderCompilePassed && eventDispatchPassed && jobPassed
    && viewsPassed;

const directShutdownPassed = await stopBundleGracefully(
    "Stopping direct server — SIGTERM must complete a graceful, exit-0 shutdown",
    directServer,
    [
        {
            fragment: "A job with a delay ran at once, because its connection uses the sync driver.",
            meaning: "the sync driver did not warn that the route's one-minute delay was not honoured",
        },
        {
            fragment: "SyncCalendarJob",
            meaning: "no log line named the job, which the queue reads from its class key",
        },
    ]
);

if (directPassed)
{
    log("Step 3 PASSED — all direct-connection smoke tests passed");
}

// ---------------------------------------------------------------------------
// Steps 4–5: behind a trusted proxy, X-Forwarded-* (the dominant topology)
// ---------------------------------------------------------------------------

const proxyXForwardedServer = await bootBundle(
    `Step 4 — booting compiled bundle (behind a trusted proxy, X-Forwarded-*) on port ${proxyXForwardedPort}`,
    proxyXForwardedPort,
    { TRUSTED_PROXIES: "127.0.0.1", TRUSTED_HOSTS: "127.0.0.1,shop.example.com,*.example.com" }
);

log("Step 4 PASSED — proxy-mode bundle booted");

const proxyXForwardedPassed = await runSmokeBatch(
    "Step 5 — running trusted-proxy smoke tests (X-Forwarded-*)",
    proxyXForwardedTests,
    proxyXForwardedPort
);

const proxyXForwardedShutdownPassed = await stopBundleGracefully(
    "Stopping X-Forwarded-* proxy server — SIGTERM must complete a graceful, exit-0 shutdown",
    proxyXForwardedServer
);

if (proxyXForwardedPassed)
{
    log("Step 5 PASSED — all X-Forwarded-* smoke tests passed");
}

// ---------------------------------------------------------------------------
// Steps 6–7: behind a trusted proxy, RFC 7239 Forwarded (conflict rejection)
// ---------------------------------------------------------------------------

const proxyForwardedServer = await bootBundle(
    `Step 6 — booting compiled bundle (behind a trusted proxy, RFC 7239) on port ${proxyForwardedPort}`,
    proxyForwardedPort,
    {
        TRUSTED_PROXIES: "127.0.0.1",
        TRUSTED_HOSTS: "127.0.0.1,shop.example.com,*.example.com",
        TRUSTED_PROXY_FORWARDED: "true",
    }
);

log("Step 6 PASSED — proxy-mode bundle booted");

const proxyForwardedPassed = await runSmokeBatch(
    "Step 7 — running trusted-proxy smoke tests (RFC 7239 Forwarded)",
    proxyForwardedTests,
    proxyForwardedPort
);

const proxyForwardedShutdownPassed = await stopBundleGracefully(
    "Stopping RFC 7239 proxy server — SIGTERM must complete a graceful, exit-0 shutdown",
    proxyForwardedServer
);

if (proxyForwardedPassed)
{
    log("Step 7 PASSED — all RFC 7239 smoke tests passed");
}

// ---------------------------------------------------------------------------
// Step 8: console channel — bundle purity + in-bundle command dispatch
// ---------------------------------------------------------------------------

log("Step 8 — console channel checks (bundle purity + command dispatch)");

let consolePassed = true;

// Purity: the console-only UX libraries are dynamically imported and marked
// --external, so their import SPECIFIERS remain in the bundle but their
// IMPLEMENTATIONS must not be inlined. Each marker below is a distinctive
// implementation string: cli-spinners/ora ship the braille dots frames,
// figlet's parser carries the FLF font magic.
const bundleText = await Bun.file(bundlePath).text();
const inlinedImplementationMarkers: readonly (readonly [string, string])[] = [
    ["⠋⠙⠹", "cli-spinners/ora braille frames"],
    ["flf2a", "figlet FLF font magic"],
];

for (const [marker, markerLabel] of inlinedImplementationMarkers)
{
    if (bundleText.includes(marker))
    {
        console.error(`  FAIL [bundle purity]: found inlined ${markerLabel} in dist/main.compiled.js`);
        consolePassed = false;
    }
    else
    {
        log(`  PASS — no inlined ${markerLabel} in the bundle`);
    }
}

// Dispatch: the compiled bundle is argv-aware — `bun dist/main.compiled.js
// <command>` must resolve userland commands from the embedded manifest and
// dispatch them with constructor + method DI, no source tree needed.
async function runBundleCommand(
    commandArguments: readonly string[]
): Promise<{ exitCode: number; stdout: string }>
{
    const commandProcess = Bun.spawn(
        bundleCommandLine(...commandArguments),
        {
            cwd: exampleAppBasePath,
            env: environmentForBundle({ APP_PORT: "0", APP_HOSTNAME: "127.0.0.1" }),
            stdout: "pipe",
            stderr: "pipe",
        }
    );

    const stdout = await new Response(commandProcess.stdout).text();
    const exitCode = await commandProcess.exited;

    return { exitCode: exitCode, stdout: stdout };
}

const bundleListResult = await runBundleCommand(["list", "--no-ansi"]);

if (bundleListResult.exitCode === 0 && bundleListResult.stdout.includes("calendar:sync"))
{
    log("  PASS — bundle `list` exits 0 and shows the manifest-discovered calendar:sync");
}
else
{
    console.error(
        `  FAIL [bundle list]: exit ${bundleListResult.exitCode}; ` +
        `calendar:sync ${bundleListResult.stdout.includes("calendar:sync") ? "present" : "MISSING"}`
    );
    consolePassed = false;
}

const bundleSyncResult = await runBundleCommand(["calendar:sync", "--dry-run", "--no-ansi"]);

if (
    bundleSyncResult.exitCode === 0
    && bundleSyncResult.stdout.includes("Conflict checker resolved via DI: true")
    && bundleSyncResult.stdout.includes("Calendar sync for 'google' complete.")
)
{
    log("  PASS — bundle `calendar:sync --dry-run` dispatches with DI and exits 0");
}
else
{
    console.error(
        `  FAIL [bundle calendar:sync]: exit ${bundleSyncResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(bundleSyncResult.stdout.slice(-400))}`
    );
    consolePassed = false;
}

// Help renders from the manifest EMBEDDED in the bundle — the command class
// is never loaded for --help — so the argument and option rows can only come
// from the compiled artefacts carrying the full grammar, not just the names.
const bundleHelpResult = await runBundleCommand(["calendar:sync", "--help", "--no-ansi"]);

if (
    bundleHelpResult.exitCode === 0
    && bundleHelpResult.stdout.includes("provider")
    && bundleHelpResult.stdout.includes("--dry-run")
)
{
    log("  PASS — bundle `calendar:sync --help` renders the embedded-manifest grammar (provider + --dry-run) and exits 0");
}
else
{
    console.error(
        `  FAIL [bundle calendar:sync --help]: exit ${bundleHelpResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(bundleHelpResult.stdout.slice(-400))}`
    );
    consolePassed = false;
}

// The session's commands are in the bundle's manifest, and `session:revoke`
// names the flag that signs everyone out as --everyone, so it cannot be read
// as "all of one user's sessions".
const sessionRevokeHelpResult = await runBundleCommand(["session:revoke", "--help", "--no-ansi"]);

if (sessionRevokeHelpResult.exitCode === 0 && sessionRevokeHelpResult.stdout.includes("--everyone"))
{
    log("  PASS — bundle `session:revoke --help` shows --everyone and exits 0");
}
else
{
    console.error(
        `  FAIL [bundle session:revoke --help]: exit ${sessionRevokeHelpResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(sessionRevokeHelpResult.stdout.slice(-400))}`
    );
    consolePassed = false;
}

// A known command given an unknown flag must exit 2 (INVALID) from the
// bundle. The parse issue itself prints to stderr; the usage hint prints to
// stdout — asserting the usage line pins the parse-issue branch rather than
// accepting any non-zero outcome.
const bundleInvalidResult = await runBundleCommand(["calendar:sync", "--frobnicate", "--no-ansi"]);

if (
    bundleInvalidResult.exitCode === 2
    && bundleInvalidResult.stdout.includes("Usage: voltis calendar:sync")
)
{
    log("  PASS — bundle `calendar:sync --frobnicate` exits 2 (INVALID) with the usage hint");
}
else
{
    console.error(
        `  FAIL [bundle calendar:sync --frobnicate]: exit ${bundleInvalidResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(bundleInvalidResult.stdout.slice(-400))}`
    );
    consolePassed = false;
}

// An unknown command exits 1, and the did-you-mean suggester — fed by the
// embedded manifest's command names — offers the real command on stdout.
const bundleUnknownResult = await runBundleCommand(["calendar:snyc", "--no-ansi"]);

if (
    bundleUnknownResult.exitCode === 1
    && bundleUnknownResult.stdout.includes("calendar:sync")
)
{
    log("  PASS — bundle unknown `calendar:snyc` exits 1 and suggests calendar:sync");
}
else
{
    console.error(
        `  FAIL [bundle calendar:snyc]: exit ${bundleUnknownResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(bundleUnknownResult.stdout.slice(-400))}`
    );
    consolePassed = false;
}

if (consolePassed)
{
    log("Step 8 PASSED — bundle purity + in-bundle command dispatch verified");
}

// ---------------------------------------------------------------------------
// Step 9: detached server lifecycle (server:start/status/restart/stop)
// ---------------------------------------------------------------------------

log(`Step 9 — detached server lifecycle through the bundle on port ${detachedServerPort}`);

/**
 * The pid the instance lock currently names, or `null` when the file is
 * absent or holds anything but digits — mirrors ServerPidFile's own
 * tolerance, because the lock is exactly what the commands read.
 */
function readDetachedServerPidFromInstanceLock(): number | null
{
    let rawPidContents: string;

    try
    {
        rawPidContents = readFileSync(detachedServerPidFilePath, "utf-8");
    }
    catch (readError)
    {
        if ((readError as NodeJS.ErrnoException).code === "ENOENT")
        {
            return null;
        }

        throw readError;
    }

    const trimmedPidContents = rawPidContents.trim();

    if (/^\d+$/.test(trimmedPidContents) === false)
    {
        return null;
    }

    return Number(trimmedPidContents);
}

/** Idempotent — hand whatever pid the instance lock names to the survivor reaper. */
function registerDetachedServerPidFromInstanceLock(): void
{
    const recordedPid = readDetachedServerPidFromInstanceLock();

    if (recordedPid !== null)
    {
        detachedServerPidsToReap.add(recordedPid);
    }
}

/**
 * Run one `server:*` control command through the compiled bundle with the
 * Step 9 port env. The env reaches the COMMAND process; the detached child
 * inherits the command's full environment by design (the operator's shell
 * env is the deployment env), which is how the child binds 4815, and how
 * the placeholders `mailPlaceholdersForDetachedServer()` gives keep the
 * MAIL_* values of the app's `.env` out of it, though the child reads
 * `.env` files. The wait
 * is bounded: a control command wedged past its own internal budgets is
 * SIGKILL'd and fails the script loud — after registering whatever pid the
 * instance lock names, so fail() can reap an already-spawned child.
 */
async function runServerControlCommand(
    commandArguments: readonly string[]
): Promise<{ exitCode: number; stdout: string; stderr: string }>
{
    const commandProcess = Bun.spawn(
        bundleCommandLine(...commandArguments, "--no-ansi"),
        {
            cwd: exampleAppBasePath,
            env: environmentForBundle({
                ...mailPlaceholdersForDetachedServer(),
                APP_PORT: String(detachedServerPort),
                APP_HOSTNAME: "127.0.0.1",
                APP_URL: `http://127.0.0.1:${detachedServerPort}`,
            }),
            stdout: "pipe",
            stderr: "pipe",
        }
    );

    const stdoutTextPromise = new Response(commandProcess.stdout).text();
    const stderrTextPromise = new Response(commandProcess.stderr).text();

    let commandDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
    let raceOutcome: number | "timed-out";

    try
    {
        raceOutcome = await Promise.race([
            commandProcess.exited,
            new Promise<"timed-out">((resolve) =>
            {
                commandDeadlineTimer = setTimeout(() => resolve("timed-out"), serverControlCommandTimeoutMs);
            }),
        ]);
    }
    finally
    {
        if (commandDeadlineTimer !== null)
        {
            clearTimeout(commandDeadlineTimer);
        }
    }

    if (raceOutcome === "timed-out")
    {
        // The SIGKILL forces pipe EOF, settling both reads; the detached
        // child (if one got as far as the instance lock) is registered so
        // fail()'s reaper ends it too.
        commandProcess.kill("SIGKILL");
        registerDetachedServerPidFromInstanceLock();
        const stdoutTail = (await stdoutTextPromise).trim();
        const stderrTail = (await stderrTextPromise).trim();
        fail(
            `'${commandArguments.join(" ")}' did not exit within ${serverControlCommandTimeoutMs}ms — ` +
                "the control command wedged past every internal budget it owns.\n\n" +
                "Last stdout (tail):\n" +
                (stdoutTail.length > 0 ? stdoutTail.slice(-4000) : "(empty)") +
                "\n\nLast stderr (tail):\n" +
                (stderrTail.length > 0 ? stderrTail.slice(-4000) : "(empty)")
        );
    }

    return { exitCode: raceOutcome, stdout: await stdoutTextPromise, stderr: await stderrTextPromise };
}

let detachedPassed = true;

// 9a. Pre-clean: stop is idempotent — already-stopped is the goal state, so
// exit 0 either way — which establishes the known-empty instance state the
// lifecycle below asserts against. This is also what unpoisons port 4815
// after an ABORTED previous run: the pid set dies with the aborted process,
// so a leftover detached instance is only reachable through the lock file,
// and server:stop is the tool that reads it.
const precleanStopResult = await runServerControlCommand(["server:stop"]);

if (precleanStopResult.exitCode !== 0)
{
    fail(
        `pre-clean 'server:stop' exited ${precleanStopResult.exitCode} — cannot establish a known-empty instance state.\n` +
            `Stdout tail: ${JSON.stringify(precleanStopResult.stdout.slice(-1000))}\n` +
            `Stderr tail: ${JSON.stringify(precleanStopResult.stderr.slice(-1000))}`
    );
}

log("  PASS — pre-clean server:stop exits 0 (idempotent: already-stopped is the goal state)");

// 9b. server:start --dist detaches a child running THIS bundle, confirms it
// is genuinely serving, and reports its pid. The pid is registered with the
// survivor reaper the moment the lock exists — pid tracking is the only
// handle this script has on a session-detached grandchild.
const startResult = await runServerControlCommand(["server:start", "--dist"]);
registerDetachedServerPidFromInstanceLock();

if (startResult.exitCode !== 0 || startResult.stdout.includes("Server running — pid ") === false)
{
    fail(
        `'server:start --dist' did not report a running server: exit ${startResult.exitCode}.\n` +
            `Stdout tail: ${JSON.stringify(startResult.stdout.slice(-1500))}\n` +
            `Stderr tail: ${JSON.stringify(startResult.stderr.slice(-1500))}`
    );
}

const startedPid = readDetachedServerPidFromInstanceLock();

if (startedPid === null)
{
    fail("'server:start --dist' exited 0 but the instance lock at storage/framework/server.pid names no pid.");
}

const reportedStartPidMatch = /Server running — pid (\d+)/.exec(startResult.stdout);

if (reportedStartPidMatch !== null && Number(reportedStartPidMatch[1]) === startedPid)
{
    log(`  PASS — server:start --dist exits 0, reports 'Server running — pid ${startedPid}', and the instance lock agrees`);
}
else
{
    console.error(
        `  FAIL [start pid cross-check]: the pid server:start reported (${reportedStartPidMatch?.[1] ?? "none"}) ` +
        `does not match the instance lock (${startedPid}).`
    );
    detachedPassed = false;
}

if (existsSync(detachedServerStatusFilePath) === true)
{
    log("  PASS — the status heartbeat file exists at storage/framework/server.status.json");
}
else
{
    console.error("  FAIL [start status file]: storage/framework/server.status.json was not written by the detached child");
    detachedPassed = false;
}

// 9c. The detached child must answer real HTTP on its port, reached
// directly by this script — not just by the launcher's own probe. Any
// settled response proves the detached instance is serving; which routes
// exist at / is the Step 3 batch's business, not this one's.
try
{
    const detachedFetchResponse = await fetch(`http://127.0.0.1:${detachedServerPort}/`, {
        signal: AbortSignal.timeout(2_000),
        redirect: "manual",
    });
    await detachedFetchResponse.text();

    log(`  PASS — direct fetch to http://127.0.0.1:${detachedServerPort}/ received an HTTP response (status ${detachedFetchResponse.status})`);
}
catch (fetchError)
{
    console.error(
        `  FAIL [detached fetch]: no HTTP response from the detached server on port ${detachedServerPort}: ` +
        `${fetchError instanceof Error ? fetchError.message : String(fetchError)}`
    );
    detachedPassed = false;
}

// 9d. server:status against the live instance: exit 0 and the running
// branch's box line, pinned to the exact pid so a stale snapshot from a
// previous instance could never satisfy it.
const statusRunningResult = await runServerControlCommand(["server:status"]);

if (
    statusRunningResult.exitCode === 0
    && statusRunningResult.stdout.includes(`running — pid ${startedPid}`)
)
{
    log(`  PASS — server:status exits 0 and reports 'running — pid ${startedPid}'`);
}
else
{
    console.error(
        `  FAIL [server:status running]: expected exit 0 reporting 'running — pid ${startedPid}', got exit ${statusRunningResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(statusRunningResult.stdout.slice(-800))}`
    );
    detachedPassed = false;
}

// 9e. server:restart --dist replaces the instance: a fresh pid in the lock,
// and the old pid genuinely dead — not two instances fighting over 4815.
const restartResult = await runServerControlCommand(["server:restart", "--dist"]);
registerDetachedServerPidFromInstanceLock();

const restartedPid = readDetachedServerPidFromInstanceLock();

if (
    restartResult.exitCode === 0
    && restartResult.stdout.includes("Server running — pid ")
    && restartedPid !== null
    && restartedPid !== startedPid
)
{
    log(`  PASS — server:restart --dist replaces the instance: pid ${startedPid} -> ${restartedPid}`);
}
else
{
    console.error(
        `  FAIL [server:restart]: expected exit 0 with a fresh pid in the lock (old ${startedPid}), got exit ${restartResult.exitCode}, ` +
        `lock pid ${restartedPid === null ? "missing" : restartedPid}.\n` +
        `  Stdout tail: ${JSON.stringify(restartResult.stdout.slice(-1000))}\n` +
        `  Stderr tail: ${JSON.stringify(restartResult.stderr.slice(-1000))}`
    );
    detachedPassed = false;
}

if (isProcessAlive(startedPid) === false)
{
    log(`  PASS — the pre-restart instance (pid ${startedPid}) is no longer running`);
    detachedServerPidsToReap.delete(startedPid);
}
else
{
    console.error(
        `  FAIL [restart old instance]: pid ${startedPid} is still alive after server:restart — ` +
        "the stop half did not end the old instance."
    );
    detachedPassed = false;
}

// 9f. server:stop ends the instance via the graceful branch — 'Server
// stopped — pid …' is only printed when SIGTERM sufficed; the forced branch
// says '(forced)' and the not-running branch never names a pid — and sweeps
// both instance files.
const stopResult = await runServerControlCommand(["server:stop"]);

if (stopResult.exitCode === 0 && stopResult.stdout.includes("Server stopped — pid ") === true)
{
    log("  PASS — server:stop exits 0 via the graceful branch ('Server stopped — pid …', not forced)");
}
else
{
    console.error(
        `  FAIL [server:stop]: expected exit 0 via the graceful branch, got exit ${stopResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(stopResult.stdout.slice(-800))}\n` +
        `  Stderr tail: ${JSON.stringify(stopResult.stderr.slice(-800))}`
    );
    detachedPassed = false;
}

const pidFileSwept = existsSync(detachedServerPidFilePath) === false;
const statusFileSwept = existsSync(detachedServerStatusFilePath) === false;

if (pidFileSwept === true && statusFileSwept === true)
{
    log("  PASS — server:stop swept both instance files (server.pid, server.status.json)");
}
else
{
    console.error(
        `  FAIL [stop sweep]: pid file ${pidFileSwept ? "gone" : "REMAINS"}, ` +
        `status file ${statusFileSwept ? "gone" : "REMAINS"} after server:stop.`
    );
    detachedPassed = false;
}

if (restartedPid !== null)
{
    if (isProcessAlive(restartedPid) === false)
    {
        log(`  PASS — the stopped instance (pid ${restartedPid}) is no longer running`);
        detachedServerPidsToReap.delete(restartedPid);
    }
    else
    {
        console.error(
            `  FAIL [stop liveness]: pid ${restartedPid} is still alive after server:stop reported success.`
        );
        detachedPassed = false;
    }
}

// 9g. server:status now reports the stopped-cleanly branch: exit 1, the
// not-running line, and NO stale-file hint — that hint only fires when
// leftover instance files remain, which 9f just proved are gone.
const statusStoppedResult = await runServerControlCommand(["server:status"]);

if (
    statusStoppedResult.exitCode === 1
    && statusStoppedResult.stdout.includes("Server is not running.")
    && statusStoppedResult.stdout.includes("Stale instance files remain") === false
)
{
    log("  PASS — server:status exits 1 via the stopped-cleanly branch ('Server is not running.', no stale-file hint)");
}
else
{
    console.error(
        `  FAIL [server:status stopped]: expected exit 1 via the stopped-cleanly branch, got exit ${statusStoppedResult.exitCode}. ` +
        `Stdout tail: ${JSON.stringify(statusStoppedResult.stdout.slice(-800))}`
    );
    detachedPassed = false;
}

if (detachedPassed)
{
    log("Step 9 PASSED — detached server lifecycle verified through the bundle");
}

// ---------------------------------------------------------------------------
// Steps 10–11: mail, on the log mailer and the sync queue
// ---------------------------------------------------------------------------

/**
 * The demo's preview frame and the mail routes answer only under
 * APP_ENV=development, and the log mailer writes its line at the info
 * level, so both are pinned here whatever a developer's .env sets.
 */
const mailBundleServer = await bootBundle(
    `Step 10 — booting compiled bundle (mail, on the log mailer and the sync queue) on port ${mailBundlePort}`,
    mailBundlePort,
    { APP_ENV: "development", LOG_LEVEL: "info" }
);

log("Step 10 PASSED — mail bundle booted");

const mailChecksPassed = await runCheckSafely("mail from the bundle", () => runMailFromBundleCheck(mailBundlePort));

const mailBundleShutdownPassed = await stopBundleGracefully(
    "Stopping mail server — SIGTERM must complete a graceful, exit-0 shutdown",
    mailBundleServer,
    [
        {
            fragment: "The 'log' mailer wrote a mail to the log",
            meaning: "the preview frame sent a mail, or a mail route sent no mail or more than one: each route sends exactly one",
            occurrences: 2,
        },
    ]
);

if (mailChecksPassed)
{
    log("Step 11 PASSED — each mail route sends one mail, and the preview frame none");
}

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

// Clean up generated build artefacts so the next dev run starts clean.
await rm(resolvePath(exampleAppBasePath, "storage/framework/cache"), { recursive: true, force: true });

const allShutdownsPassed = directShutdownPassed && proxyXForwardedShutdownPassed && proxyForwardedShutdownPassed
    && mailBundleShutdownPassed;

if (
    !directPassed || !proxyXForwardedPassed || !proxyForwardedPassed || !consolePassed || !detachedPassed
    || !mailChecksPassed || !allShutdownsPassed
)
{
    fail("One or more smoke tests failed — see above for details.");
}

logSuccessComplete("E2E build smoke test COMPLETE ✓");

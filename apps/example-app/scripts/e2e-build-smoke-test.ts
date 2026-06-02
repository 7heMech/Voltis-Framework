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
 */

import { resolve as resolvePath, dirname as dirnamePath } from "node:path";
import { fileURLToPath } from "node:url";
import { rm } from "node:fs/promises";

const exampleAppBasePath = resolvePath(
    fileURLToPath(import.meta.url),
    "../../"
);

const voltisCliPath = resolvePath(
    exampleAppBasePath,
    "../../packages/voltis-framework/bin/voltis.ts"
);

const testPort = 4812;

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

function fail(message: string): never
{
    console.error(`\n[e2e] FAIL: ${message}`);
    process.exit(1);
}

async function sleep(milliseconds: number): Promise<void>
{
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

async function httpRequest(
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

    const response = await fetch(`http://127.0.0.1:${testPort}${path}`, requestInit);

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
// Step 2: boot the bundle
// ---------------------------------------------------------------------------

log(`Step 2 — booting compiled bundle on port ${testPort}`);

const bundlePath = resolvePath(exampleAppBasePath, "dist/main.compiled.js");
const serverProcess = Bun.spawn(
    ["bun", bundlePath],
    {
        cwd: exampleAppBasePath,
        env: {
            ...process.env,
            APP_PORT: String(testPort),
            APP_HOSTNAME: "127.0.0.1",
            APP_URL: `http://127.0.0.1:${testPort}`,
        },
        stdout: "pipe",
        stderr: "pipe",
    }
);

// Wait for the server to start (poll for readiness).
let booted = false;

for (let attempt = 0; attempt < 20; attempt += 1)
{
    await sleep(300);
    try
    {
        const response = await fetch(`http://127.0.0.1:${testPort}/`, {
            signal: AbortSignal.timeout(500),
            redirect: "manual",
        });

        if (response.status > 0)
        {
            booted = true;
            break;
        }
    }
    catch
    {
        // Server not ready yet.
    }
}

if (!booted)
{
    serverProcess.kill();
    const stderr = await new Response(serverProcess.stderr).text();
    const stdout = await new Response(serverProcess.stdout).text();
    const stdoutPreview = stdout.trim().length > 0 ? stdout.trim().slice(-4000) : "(empty)";
    const stderrPreview = stderr.trim().length > 0 ? stderr.trim().slice(-4000) : "(empty)";
    fail(
        "Bundle did not become HTTP-ready within 6 seconds. " +
            "Common causes: the process bound a different port (e.g. config not loaded and defaulting to 80), " +
            "or boot failed before listen().\n\n" +
            "Last stdout (tail):\n" +
            stdoutPreview +
            "\n\nLast stderr (tail):\n" +
            stderrPreview
    );
}

log("Step 2 PASSED — bundle booted");

// ---------------------------------------------------------------------------
// Step 3: HTTP smoke tests
// ---------------------------------------------------------------------------

log("Step 3 — running HTTP smoke tests");

const smokeTests: Array<{
    readonly description: string;
    readonly method: HttpMethod;
    readonly path: string;
    readonly jsonBody?: unknown;
    readonly headers?: Record<string, string>;
    readonly expectedStatus: number;
    readonly bodyCheck: (body: unknown) => boolean;
    readonly headerCheck?: (headers: Headers) => boolean;
}> = [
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
    // mapped to 422 at the HTTP boundary at all.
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
            const fields = record["fields"];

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
    //   - group middleware `HttpGroup.Api`        → ApiMiddleware
    //   - group middleware `CalendarAdmin`        → expands to `[HttpGroup.Web, CalendarAdminMiddleware]`
    //                                                  → WebMiddleware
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
];

let allPassed = true;

for (const smokeTest of smokeTests)
{
    try
    {
        const { status, body, headers } = await httpRequest(smokeTest.method, smokeTest.path, smokeTest.jsonBody, smokeTest.headers);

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

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

serverProcess.kill();

// Clean up generated build artefacts so the next dev run starts clean.
await rm(resolvePath(exampleAppBasePath, "storage/framework/cache"), { recursive: true, force: true });

if (!allPassed)
{
    fail("One or more smoke tests failed — see above for details.");
}

log("Step 3 PASSED — all HTTP smoke tests passed");
logSuccessComplete("E2E build smoke test COMPLETE ✓");

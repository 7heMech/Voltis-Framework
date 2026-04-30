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
 *      not .name lookup).
 *
 * Failure modes caught:
 *   - Missing `export` keyword on a controller / service definition class.
 *   - Non-exported classes that break `loadConstructorForClassKey` in prod.
 *   - Module boot failures (wrong registry, missing module entry).
 *   - Serialisation / deserialisation regressions in the dependency-map payload.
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

async function httpGet(path: string): Promise<{ status: number; body: unknown }>
{
    const response = await fetch(`http://127.0.0.1:${testPort}${path}`, {
        redirect: "follow",
    });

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

    return { status: response.status, body: body };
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
    readonly path: string;
    readonly expectedStatus: number;
    readonly bodyCheck: (body: unknown) => boolean;
}> = [
    {
        description: "GET /api/calendar/ returns 200 with route and message fields",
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
];

let allPassed = true;

for (const smokeTest of smokeTests)
{
    try
    {
        const { status, body } = await httpGet(smokeTest.path);

        if (status !== smokeTest.expectedStatus)
        {
            console.error(`  FAIL [${smokeTest.description}]: expected status ${smokeTest.expectedStatus}, got ${status}`);
            allPassed = false;
            continue;
        }

        if (!smokeTest.bodyCheck(body))
        {
            console.error(`  FAIL [${smokeTest.description}]: body check failed. Body: ${JSON.stringify(body)}`);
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

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

import { DetachedServerAppFixture } from "../Support/DetachedServerAppFixture";
import { DetachedServerReaper } from "../Support/DetachedServerReaper";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * `voltis dev` as a terminal runs it: a real `dev` process starting a
 * real server from the fixture's `main.ts`, with the application's own
 * files changed under it and signals sent to its whole process group,
 * as a terminal sends `Ctrl+C`, and as it sends `SIGHUP` when it is
 * closed. A restart must answer the request in flight, and stopping
 * must leave no process running and none of `dev`'s or the server's
 * files behind. A run whose `storage/framework` is removed under it
 * stops, with its server, and says why. A change to `.env` reaches the
 * restarted server, while a value set in the shell keeps winning over
 * the file. Real processes take real time, so every case is slow-gated.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

const APPLICATION_ANNOUNCED = "The application is at ";
const PROBE_MODULE = "modules/DevProbe/DevProbeModule.ts";

/** The base app, with the probe module whose slow route a restart answers, and the markers its env schema declares. */
function composeDevApp(): Promise<string>
{
    return DetachedServerAppFixture.compose({
        "env.schema.ts": { copyFrom: FeatureFixtureComposer.overridePath("dev-app", "env.schema.ts") },
        [PROBE_MODULE]: { copyFrom: FeatureFixtureComposer.overridePath("dev-app", PROBE_MODULE) },
        "modules/DevProbe/Interface/Routes/dev-probe.routes.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("dev-app", "modules/DevProbe/Interface/Routes/dev-probe.routes.ts"),
        },
    });
}

/** The address `dev` printed for the application, read from its output. */
function announcedAddressOf(dev: SubprocessApp): string
{
    const address = new RegExp(`${APPLICATION_ANNOUNCED}(http://\\S+?)\\.(?:\\s|$)`, "u").exec(dev.standardOutput)?.[1];

    if (address === undefined)
    {
        throw new Error(`dev printed no application address:\n${dev.standardOutput}`);
    }

    return address;
}

function serverPidOf(applicationRoot: string): number
{
    return Number(readFileSync(joinPath(applicationRoot, "storage/framework/server.pid"), "utf-8").trim());
}

function isRunning(pid: number): boolean
{
    try
    {
        process.kill(pid, 0);

        return true;
    }
    catch (probeError)
    {
        if ((probeError as NodeJS.ErrnoException).code === "ESRCH")
        {
            return false;
        }

        throw probeError;
    }
}

async function startDev(applicationRoot: string, shellEnvironment: Readonly<Record<string, string>> = {}): Promise<SubprocessApp>
{
    return await SubprocessApp.start(applicationRoot, {
        arguments: ["dev"],
        env: shellEnvironment,
        readiness: { kind: "output", fragment: APPLICATION_ANNOUNCED },
        readyTimeoutMs: 20_000,
    });
}

/** The address `dev` printed for the server it restarted, read from its output. */
function restartedAddressOf(dev: SubprocessApp): string
{
    const address = /The server is listening again at (http:\/\/\S+?), /u.exec(dev.standardOutput)?.[1];

    if (address === undefined)
    {
        throw new Error(`dev printed no address for the restarted server:\n${dev.standardOutput}`);
    }

    return address;
}

async function envMarkersAt(address: string): Promise<unknown>
{
    return await (await fetch(new URL("/env-markers", address))).json();
}

describe("voltis dev, as a terminal runs it", () =>
{
    DetachedServerReaper.installTeardown();
    SubprocessApp.installTeardown();
    FeatureTestHarness.installIsolation();

    slowTest("a change restarts the server once, and a request in flight is answered in full first", async () =>
    {
        const applicationRoot = await composeDevApp();
        const dev = await startDev(applicationRoot);
        const address = announcedAddressOf(dev);
        const firstServerPid = serverPidOf(applicationRoot);

        const inFlight = fetch(new URL("/slow?ms=1500", address));

        await dev.waitForStandardOutput("DEV_PROBE_SLOW_REQUEST_ENTERED:1500", 10_000);
        writeFileSync(joinPath(applicationRoot, PROBE_MODULE), `${readFileSync(joinPath(applicationRoot, PROBE_MODULE), "utf-8")}\n`, "utf-8");

        const response = await inFlight;

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ completed: true, sleptForMs: 1500 });

        await dev.waitForStandardOutput("The server is listening again at", 20_000);

        // The fixture asks for port 0, so the restarted server listens on a
        // port of its own, which dev names.
        const restartedAddress = restartedAddressOf(dev);

        expect(serverPidOf(applicationRoot)).not.toBe(firstServerPid);
        expect(isRunning(firstServerPid)).toBe(false);
        expect(dev.standardOutput.split("Restarting the server...").length - 1).toBe(1);
        expect((await fetch(new URL("/hello", restartedAddress))).status).toBe(200);
    }, 60_000);

    slowTest("a change to .env reaches the restarted server, and a value set in the shell still wins over the file", async () =>
    {
        const applicationRoot = await composeDevApp();
        const envFilePath = joinPath(applicationRoot, ".env");

        writeFileSync(envFilePath, "DEV_PROBE_FILE_MARKER=first\nDEV_PROBE_SHELL_MARKER=from-file\n", "utf-8");

        const dev = await startDev(applicationRoot, { DEV_PROBE_SHELL_MARKER: "from-shell" });

        expect(await envMarkersAt(announcedAddressOf(dev))).toEqual({ fileMarker: "first", shellMarker: "from-shell" });

        writeFileSync(envFilePath, "DEV_PROBE_FILE_MARKER=second\nDEV_PROBE_SHELL_MARKER=from-file-changed\n", "utf-8");
        await dev.waitForStandardOutput("The server is listening again at", 20_000);

        expect(await envMarkersAt(restartedAddressOf(dev))).toEqual({ fileMarker: "second", shellMarker: "from-shell" });
        expect(dev.standardError).not.toContain("env files could not be read");
    }, 60_000);

    slowTest.each([
        ["Ctrl+C in its terminal, which sends SIGINT to the whole group", "SIGINT"],
        ["the terminal being closed, which sends SIGHUP to the whole group", "SIGHUP"],
    ] as const)("%s stops dev and the server, and leaves no process and no file", async (_label, signalName) =>
    {
        const applicationRoot = await composeDevApp();
        const dev = await startDev(applicationRoot);
        const serverPid = serverPidOf(applicationRoot);

        dev.signal(signalName);

        const exit = await dev.waitForExit(30_000);

        expect(exit).toEqual({ exitCode: 0, signalCode: null });
        expect(isRunning(serverPid)).toBe(false);

        for (const leftFile of ["storage/framework/dev.pid", "storage/framework/server.pid", "storage/framework/server.status.json"])
        {
            expect(existsSync(joinPath(applicationRoot, leftFile))).toBe(false);
        }
    }, 60_000);

    slowTest("storage/framework removed while dev runs stops dev with exit code 1 and its server with it, saying what happened and what to do", async () =>
    {
        const applicationRoot = await composeDevApp();
        const dev = await startDev(applicationRoot);
        const serverPid = serverPidOf(applicationRoot);

        rmSync(joinPath(applicationRoot, "storage/framework"), { recursive: true, force: true });

        const exit = await dev.waitForExit(30_000);

        expect(exit).toEqual({ exitCode: 1, signalCode: null });
        expect(isRunning(serverPid)).toBe(false);
        expect(dev.standardError).toContain("storage/framework' was removed while 'voltis dev' was running.");
        expect(dev.standardError).toContain("Start 'voltis dev' again, which writes the files afresh.");

        // Nothing the run or its server wrote on the way out names a process that is gone.
        for (const leftFile of ["storage/framework/dev.pid", "storage/framework/server.pid", "storage/framework/server.status.json"])
        {
            expect(existsSync(joinPath(applicationRoot, leftFile))).toBe(false);
        }
    }, 60_000);
});

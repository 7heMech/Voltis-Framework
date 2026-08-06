import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Command } from "@voltis/modules/Console/Command";
import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ServerStatusCommand } from "@voltis/modules/Console/Commands/ServerStatusCommand";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ServerCaptureLog } from "@voltis/modules/Console/ServerControl/ServerCaptureLog";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "@voltis/modules/Server/Instance/ServerStatusFile";

/**
 * `voltis server:status` driven directly through `handle()` on the
 * bootless tier: a fake-stream ConsoleIo, a CommandContext whose
 * basePath points at a temp app root, and a hand-built Input — the
 * same wiring the invoker performs, minus the kernel.
 *
 * The command reads REAL instance files and probes REAL urls, so the
 * tests write `storage/framework/server.pid` / `server.status.json`
 * themselves and point the snapshot's `url` at sockets they control.
 * The command is read-only by contract — every not-running scenario
 * also asserts the instance files survive byte-identical.
 */
type CapturedStreams = {
    readonly streams: ConsoleIoStreams;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createCapturedStreams(): CapturedStreams
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stdoutText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stderrText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        streams: { stdout: stdoutStream, stderr: stderrStream },
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

type CommandHarness = {
    readonly execute: () => Promise<number>;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createServerStatusHarness(basePath: string): CommandHarness
{
    const captured = createCapturedStreams();

    // Non-TTY captured streams force interactive === false and
    // AnsiMode.Never keeps every asserted substring escape-free.
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );

    const input = new Input({
        signature: ServerStatusCommand.signature,
        values: {},
    });

    const context = new CommandContext({
        commandName: "server:status",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new ServerStatusCommand();

    // Mirrors ConsoleCommandInvoker.bindConsoleContext — the invoker
    // assigns the protected io/context fields through a structural cast.
    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };
    consoleFields.context = context;
    consoleFields.io = io;

    return {
        execute: () => command.handle(),
        stdout: captured.stdout,
        stderr: captured.stderr,
    };
}

let appDirectoryPath: string;

const runningServers: Array<ReturnType<typeof Bun.serve>> = [];

function pidFilePath(): string
{
    return new ServerPidFile(appDirectoryPath).path;
}

function statusFilePath(): string
{
    return new ServerStatusFile(appDirectoryPath).path;
}

function captureLogPath(): string
{
    return new ServerCaptureLog(appDirectoryPath).path;
}

async function writeRawPidFile(rawContents: string): Promise<void>
{
    await mkdir(joinPath(appDirectoryPath, "storage", "framework"), { recursive: true });
    await writeFile(pidFilePath(), rawContents, "utf-8");
}

function isoMillisAgo(offsetMs: number): string
{
    return new Date(Date.now() - offsetMs).toISOString();
}

function buildSnapshot(overrides: Partial<ServerStatusSnapshot> = {}): ServerStatusSnapshot
{
    const nowIso = new Date().toISOString();

    const defaults: ServerStatusSnapshot = {
        pid: process.pid,
        startedAt: nowIso,
        heartbeatAt: nowIso,
        hostname: "127.0.0.1",
        port: 65_535,
        url: "http://127.0.0.1:65535/",
        appName: "status-app",
        environment: "testing",
        requestsServed: 7,
        activeRequests: 2,
        resolvedShutdownTimeoutMs: 10_000,
        entry: "/srv/status-app/main.ts",
        logFiles: ["/srv/status-app/storage/logs/voltis.log"],
    };

    return { ...defaults, ...overrides };
}

async function writeSnapshotFile(snapshot: ServerStatusSnapshot): Promise<void>
{
    await mkdir(joinPath(appDirectoryPath, "storage", "framework"), { recursive: true });
    await writeFile(statusFilePath(), `${JSON.stringify(snapshot, null, 4)}\n`, "utf-8");
}

/**
 * Extracts a `{ label, value }` row's value from the rendered status
 * box — the row shape is `│   Label   Value   │`, with the label
 * padded to at least three trailing spaces by the renderer.
 */
function boxRowValue(stdoutText: string, label: string): string
{
    const rowPattern = new RegExp(`^│\\s+${label}\\s{3,}(.*?)\\s*│$`, "m");
    const rowMatch = rowPattern.exec(stdoutText);

    if (rowMatch === null)
    {
        throw new Error(`Expected the box output to contain a "${label}" row.`);
    }

    return rowMatch[1] as string;
}

function startTeapotServer(): { readonly url: string }
{
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response("short and stout", { status: 418 }),
    });

    runningServers.push(server);

    return { url: `http://127.0.0.1:${server.port}/` };
}

/**
 * A loopback url whose port was just bound and released — connecting
 * to it is refused immediately, giving a fast, real "unreachable"
 * probe without waiting out the probe timeout.
 */
function acquireClosedPortUrl(): string
{
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(""),
    });
    const releasedPort = server.port;

    server.stop(true);

    return `http://127.0.0.1:${releasedPort}/`;
}

/** A pid that genuinely existed and is now dead — spawned, exited, and reaped before returning. */
async function spawnRealDeadPid(): Promise<number>
{
    const child = Bun.spawn([process.execPath, "-e", ""], { stdout: "ignore", stderr: "ignore" });

    await child.exited;

    return child.pid;
}

beforeEach(async () => {
    appDirectoryPath = await mkdtemp(joinPath(tmpdir(), "voltis-server-status-"));

    // The minimal markers assertVoltisAppRoot demands of an app root.
    await writeFile(joinPath(appDirectoryPath, "package.json"), `{ "name": "status-app" }\n`, "utf-8");
    await mkdir(joinPath(appDirectoryPath, "bootstrap"), { recursive: true });
    await writeFile(joinPath(appDirectoryPath, "bootstrap", "App.ts"), "export {};\n", "utf-8");
});

afterEach(async () => {
    for (const server of runningServers)
    {
        server.stop(true);
    }

    runningServers.length = 0;

    await rm(appDirectoryPath, { recursive: true, force: true });
});

describe("ServerStatusCommand", () => {
    describe("stopped cleanly — no instance files", () => {
        test("reports \"Server is not running.\" and returns Command.FAILURE without throwing or creating any files", async () => {
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stdout()).toContain("Server is not running.");

            // The stale-files hint is gated on leftover files — with a
            // clean shutdown's empty directory it must stay silent.
            expect(harness.stdout().includes("Stale instance files remain")).toBe(false);

            // Read-only: reporting must not conjure instance files into existence.
            expect(await Bun.file(pidFilePath()).exists()).toBe(false);
            expect(await Bun.file(statusFilePath()).exists()).toBe(false);
        });
    });

    describe("stale instance files — leftover state that names no live pid", () => {
        test("a malformed pid file gets the server:stop cleanup hint and is left byte-identical", async () => {
            await writeRawPidFile("not-a-pid\n");
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stdout()).toContain("Server is not running.");
            expect(harness.stdout()).toContain("Stale instance files remain — clean up with");
            expect(harness.stdout()).toContain("bun voltis server:stop");
            expect(await readFile(pidFilePath(), "utf-8")).toBe("not-a-pid\n");
        });

        test("a pid file holding digits beyond safe-integer range is treated as malformed — the stale-files hint, never a liveness check against a nonsense pid", async () => {
            await writeRawPidFile("99999999999999999999\n");
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stdout()).toContain("Server is not running.");
            expect(harness.stdout()).toContain("Stale instance files remain — clean up with");

            // Pin the path: the dead-pid branch's wording must not appear,
            // because the unparseable value never reaches process.kill.
            expect(harness.stderr().includes("which is dead")).toBe(false);
            expect(await readFile(pidFilePath(), "utf-8")).toBe("99999999999999999999\n");
        });

        test("an orphaned status file with no pid file also triggers the stale-files hint and is left byte-identical", async () => {
            await writeSnapshotFile(buildSnapshot());
            const statusContentsBefore = await readFile(statusFilePath(), "utf-8");
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stdout()).toContain("Server is not running.");
            expect(harness.stdout()).toContain("Stale instance files remain — clean up with");
            expect(await readFile(statusFilePath(), "utf-8")).toBe(statusContentsBefore);
        });
    });

    describe("unclean exit — the pid file names a dead process", () => {
        test("a dead recorded pid with a matching snapshot renders the crash diagnosis plus full forensics, and leaves both files byte-identical", async () => {
            const deadPid = await spawnRealDeadPid();
            const logFilePaths = [
                "/srv/status-app/storage/logs/voltis.log",
                "/srv/status-app/storage/logs/http.log",
            ];

            await writeRawPidFile(`${deadPid}\n`);
            await writeSnapshotFile(buildSnapshot({
                pid: deadPid,
                startedAt: "2026-08-04T12:00:00.000Z",
                heartbeatAt: isoMillisAgo(600_000),
                requestsServed: 42,
                logFiles: logFilePaths,
            }));

            const pidContentsBefore = await readFile(pidFilePath(), "utf-8");
            const statusContentsBefore = await readFile(statusFilePath(), "utf-8");
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stderr()).toContain(`the instance lock names pid ${deadPid}, which is dead`);
            expect(harness.stdout()).toContain("crashed or was force-killed");

            // Forensics from the final snapshot.
            expect(harness.stdout()).toContain("Started: 2026-08-04T12:00:00.000Z");
            expect(harness.stdout()).toMatch(/Last heartbeat: \d+s ago/);
            expect(harness.stdout()).toContain("Requests served by then: 42");

            for (const logFilePath of logFilePaths)
            {
                expect(harness.stdout()).toContain(`Log: ${logFilePath}`);
            }

            expect(harness.stdout()).toContain(`Console capture: ${captureLogPath()}`);
            expect(harness.stdout()).toContain("Clean up the stale files with");
            expect(harness.stdout()).toContain("bun voltis server:stop");

            // Read-only: diagnosing the crash never sweeps the evidence.
            expect(await readFile(pidFilePath(), "utf-8")).toBe(pidContentsBefore);
            expect(await readFile(statusFilePath(), "utf-8")).toBe(statusContentsBefore);
        });

        test("a dead recorded pid with no snapshot still reports the unclean exit — no forensics, no crash", async () => {
            const deadPid = await spawnRealDeadPid();

            await writeRawPidFile(`${deadPid}\n`);
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stderr()).toContain(`the instance lock names pid ${deadPid}, which is dead`);
            expect(harness.stdout()).toContain("crashed or was force-killed");

            // No snapshot means no forensic lines to render.
            expect(harness.stdout().includes("Started:")).toBe(false);
            expect(harness.stdout().includes("Requests served by then:")).toBe(false);

            // The capture log pointer and the cleanup hint do not depend on the snapshot.
            expect(harness.stdout()).toContain(`Console capture: ${captureLogPath()}`);
            expect(harness.stdout()).toContain("Clean up the stale files with");

            expect(await readFile(pidFilePath(), "utf-8")).toBe(`${deadPid}\n`);
            expect(await Bun.file(statusFilePath()).exists()).toBe(false);
        });

        test("a dead recorded pid whose snapshot names a DIFFERENT pid skips the forensics — the snapshot is another instance's story", async () => {
            const deadPid = await spawnRealDeadPid();

            await writeRawPidFile(`${deadPid}\n`);
            await writeSnapshotFile(buildSnapshot({
                pid: deadPid + 1,
                startedAt: "2026-08-04T12:00:00.000Z",
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stderr()).toContain(`the instance lock names pid ${deadPid}, which is dead`);
            expect(harness.stdout().includes("Started:")).toBe(false);
            expect(harness.stdout().includes("Requests served by then:")).toBe(false);
            expect(harness.stdout()).toContain(`Console capture: ${captureLogPath()}`);
        });
    });

    describe("running — a live pid with a matching snapshot", () => {
        test("renders the full status box with a real HTTP probe hitting the live listener, and returns Command.SUCCESS", async () => {
            const teapotServer = startTeapotServer();
            const logFilePaths = [
                "/srv/status-app/storage/logs/voltis.log",
                "/srv/status-app/storage/logs/http.log",
            ];

            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                url: teapotServer.url,
                logFiles: logFilePaths,
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);

            const stdoutText = harness.stdout();

            expect(stdoutText).toContain("Voltis Server");
            expect(boxRowValue(stdoutText, "Status")).toBe(`running — pid ${process.pid}`);
            expect(boxRowValue(stdoutText, "App")).toBe("status-app (testing)");
            expect(boxRowValue(stdoutText, "Address")).toBe(teapotServer.url);

            // Any HTTP status counts as responding — the probe proves the
            // listener answers, so the test server's 418 flows through.
            expect(boxRowValue(stdoutText, "HTTP").startsWith("responding (418")).toBe(true);

            expect(boxRowValue(stdoutText, "Uptime")).toMatch(/^\d+s$/);
            expect(boxRowValue(stdoutText, "Requests")).toBe("7 served, 2 active");
            expect(boxRowValue(stdoutText, "Heartbeat")).toMatch(/^\d+s ago$/);
            expect(boxRowValue(stdoutText, "Entry")).toBe("/srv/status-app/main.ts");

            for (const logFilePath of logFilePaths)
            {
                expect(stdoutText).toContain(logFilePath);
            }

            // A responding listener with a fresh heartbeat earns neither warning.
            expect(harness.stderr().includes("could not reach")).toBe(false);
            expect(harness.stderr().includes("heartbeat is stale")).toBe(false);
        });

        test("when the process is alive but nothing answers the snapshot's url, the box shows unreachable and the investigate warning fires — still Command.SUCCESS", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({ url: acquireClosedPortUrl() }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(boxRowValue(harness.stdout(), "HTTP").startsWith("unreachable — ")).toBe(true);
            expect(harness.stderr()).toContain(
                "The process is alive but the HTTP probe could not reach it — investigate."
            );
        });
    });

    describe("running but degraded — the snapshot cannot corroborate the pid", () => {
        test("a live pid with no status file reports running with the status-details-unavailable warning and no box — Command.SUCCESS", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(harness.stdout()).toContain(`Server is running — pid ${process.pid}.`);
            expect(harness.stderr()).toContain(
                "Status details are unavailable — the status file is missing or does not match the running pid."
            );
            expect(harness.stdout().includes("Voltis Server")).toBe(false);
        });

        test("a live pid whose snapshot names a DIFFERENT pid takes the same degraded path — Command.SUCCESS with the unavailable warning", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({ pid: process.pid + 1 }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(harness.stdout()).toContain(`Server is running — pid ${process.pid}.`);
            expect(harness.stderr()).toContain(
                "Status details are unavailable — the status file is missing or does not match the running pid."
            );
            expect(harness.stdout().includes("Voltis Server")).toBe(false);
        });
    });

    describe("heartbeat staleness", () => {
        test("a heartbeat ten minutes old triggers the stale-heartbeat warning while the exit code stays Command.SUCCESS", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                heartbeatAt: isoMillisAgo(600_000),
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(harness.stderr()).toContain("The status heartbeat is stale");
        });

        test("a fresh heartbeat renders without the stale-heartbeat warning", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                heartbeatAt: new Date().toISOString(),
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(harness.stderr().includes("heartbeat is stale")).toBe(false);
        });

        test("a heartbeat ten minutes in the FUTURE triggers the clock-skew warning and renders its age honestly — never a reassuring \"0s ago\"", async () => {
            // Regression: freshness judged one-sided (age <= window) plus a
            // Math.max(0, …) display clamp meant a future-dated heartbeat —
            // clock stepped back, or an edited file — showed "0s ago" with
            // no warning at all.
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                heartbeatAt: isoMillisAgo(-600_000),
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(harness.stderr()).toContain("timestamped in the future");
            expect(boxRowValue(harness.stdout(), "Heartbeat")).toContain("in the future");

            // The future case gets its own wording — the stale message
            // would misdiagnose it as a wedged process.
            expect(harness.stderr().includes("heartbeat is stale")).toBe(false);
        });

        test("a heartbeat a few seconds ahead stays inside the tolerance window — no stderr warning, but the age itself carries the clock-moved marker", async () => {
            // A future timestamp is never a normal display, however small
            // the skew — the inline marker tells the operator so even when
            // the full clock-skew warning does not fire.
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                heartbeatAt: isoMillisAgo(-5_000),
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(boxRowValue(harness.stdout(), "Heartbeat")).toBe("5s in the future (Warning: clock moved)");
            expect(harness.stderr().includes("timestamped in the future")).toBe(false);
            expect(harness.stderr().includes("heartbeat is stale")).toBe(false);
        });
    });

    describe("hostile snapshot contents — the file is user-writable and never trusted", () => {
        test("unparseable startedAt and heartbeatAt render as \"unknown\" without crashing, and an emoji app name keeps the box intact — Command.SUCCESS", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                startedAt: "not-a-date",
                heartbeatAt: "not-a-date",
                appName: "status-app ☕",
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);

            const stdoutText = harness.stdout();

            expect(boxRowValue(stdoutText, "Uptime")).toBe("unknown");
            expect(boxRowValue(stdoutText, "Heartbeat")).toBe("unknown");
            expect(boxRowValue(stdoutText, "App")).toBe("status-app ☕ (testing)");

            // An unknowable heartbeat age cannot be judged stale.
            expect(harness.stderr().includes("heartbeat is stale")).toBe(false);
        });

        test("control characters in the snapshot's rendered strings are sanitised at the echo — no ESC byte reaches either stream while the visible remainder survives", async () => {
            // The ESC introducers are written as escape sequences so the
            // file stays plain-text; the charCodeAt pin guards the byte
            // against silent drift. sanitise strips the introducer and
            // leaves the sequence remainder visible as plain text.
            const appNameWithOscTitle = "status-app \u001B]0;pwned";
            expect(appNameWithOscTitle.charCodeAt(11)).toBe(0x1B);

            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                appName: appNameWithOscTitle,
                entry: "/srv/app/\u001B[2Jmain.ts",
                logFiles: ["/srv/logs/\u001B[31mapp.log"],
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);

            const stdoutText = harness.stdout();

            expect(boxRowValue(stdoutText, "App")).toBe("status-app ]0;pwned (testing)");
            expect(boxRowValue(stdoutText, "Entry")).toBe("/srv/app/[2Jmain.ts");
            expect(boxRowValue(stdoutText, "Log")).toBe("/srv/logs/[31mapp.log");

            // The global pin: no raw ESC on either stream, from any field.
            expect(stdoutText.includes("\u001B")).toBe(false);
            expect(harness.stderr().includes("\u001B")).toBe(false);
        });

        test("control characters in an unclean exit's forensics — startedAt and log paths — are sanitised before echoing", async () => {
            const deadPid = await spawnRealDeadPid();

            // The trailing escape makes startedAt unparseable, so the RAW
            // string echo in the "Started:" line is the surface under test.
            const startedAtWithEscape = "2026-01-01T00:00:00.000Z\u001B[2J";
            expect(startedAtWithEscape.charCodeAt(24)).toBe(0x1B);

            await writeRawPidFile(`${deadPid}\n`);
            await writeSnapshotFile(buildSnapshot({
                pid: deadPid,
                startedAt: startedAtWithEscape,
                logFiles: ["\u001B]2;retitled/srv/app.log"],
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.FAILURE);
            expect(harness.stdout()).toContain("Started: 2026-01-01T00:00:00.000Z[2J");
            expect(harness.stdout()).toContain("Log: ]2;retitled/srv/app.log");
            expect(harness.stdout().includes("\u001B")).toBe(false);
            expect(harness.stderr().includes("\u001B")).toBe(false);
        });

        test("a snapshot smuggling a __proto__ key renders normally and never pollutes Object.prototype", async () => {
            const closedPortUrl = acquireClosedPortUrl();
            const hostileSnapshotJson = `{
    "__proto__": { "polluted": true },
    "pid": ${process.pid},
    "startedAt": "${new Date().toISOString()}",
    "heartbeatAt": "${new Date().toISOString()}",
    "hostname": "127.0.0.1",
    "port": 65535,
    "url": "${closedPortUrl}",
    "appName": "status-app",
    "environment": "testing",
    "requestsServed": 7,
    "activeRequests": 2,
    "resolvedShutdownTimeoutMs": 10000,
    "entry": "/srv/status-app/main.ts",
    "logFiles": []
}
`;

            await writeRawPidFile(`${process.pid}\n`);
            await mkdir(joinPath(appDirectoryPath, "storage", "framework"), { recursive: true });
            await writeFile(statusFilePath(), hostileSnapshotJson, "utf-8");
            const harness = createServerStatusHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(Command.SUCCESS);
            expect(harness.stdout()).toContain("Voltis Server");
            expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
        });
    });

    describe("uptime formatting — the unit tiers over controlled startedAt offsets", () => {
        test("an instance started about 95 seconds ago reports its uptime in the minutes tier", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                startedAt: isoMillisAgo(95_000),
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            await harness.execute();

            expect(boxRowValue(harness.stdout(), "Uptime").startsWith("1m ")).toBe(true);
        });

        test("an instance started about two hours ago reports its uptime in the hours tier", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                startedAt: isoMillisAgo(2 * 3_600_000),
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            await harness.execute();

            expect(boxRowValue(harness.stdout(), "Uptime").startsWith("2h ")).toBe(true);
        });

        test("an instance started about three days ago reports its uptime in the days tier", async () => {
            await writeRawPidFile(`${process.pid}\n`);
            await writeSnapshotFile(buildSnapshot({
                startedAt: isoMillisAgo(3 * 86_400_000),
                url: acquireClosedPortUrl(),
            }));
            const harness = createServerStatusHarness(appDirectoryPath);

            await harness.execute();

            expect(boxRowValue(harness.stdout(), "Uptime").startsWith("3d ")).toBe(true);
        });
    });
});

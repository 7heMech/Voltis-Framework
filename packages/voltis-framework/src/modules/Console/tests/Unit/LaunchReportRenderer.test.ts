import { describe, expect, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { LaunchReport } from "@voltis/modules/Console/ServerControl/DetachedServerLauncher";
import { LaunchReportRenderer } from "@voltis/modules/Console/ServerControl/LaunchReportRenderer";
import type { ServerProbeResult } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/**
 * `LaunchReportRenderer` turns a `LaunchReport` into terminal output and an
 * exit code — the single rendering path shared by `server:start` and
 * `server:restart`. Driven here over a captured-stream, non-TTY,
 * ANSI-disabled ConsoleIo so every assertion reads the exact plain text an
 * operator piping the command would see.
 *
 * The exit-code contract is the headline: only a launch the operator must
 * act on fails the command. A started server whose HTTP probe could not
 * connect still exits 0 — "started" means the child published its own
 * status record, so the process is confirmed up; the probe warns about
 * reachability from this machine, never about the launch itself.
 */

type RendererHarness = {
    readonly renderer: LaunchReportRenderer;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createCapturingStream(collect: (chunk: string) => void): NodeJS.WriteStream
{
    return {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            collect(chunk);

            return true;
        },
    } as unknown as NodeJS.WriteStream;
}

function createRendererHarness(): RendererHarness
{
    let stdoutText = "";
    let stderrText = "";

    const streams: ConsoleIoStreams = {
        stdout: createCapturingStream((chunk) => { stdoutText += chunk; }),
        stderr: createCapturingStream((chunk) => { stderrText += chunk; }),
    };

    // Non-TTY captured streams with ANSI off: no colour escapes, no
    // glyph prefixes — assertions match the renderer's words exactly.
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        streams
    );

    return {
        renderer: new LaunchReportRenderer(io),
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

const CAPTURE_PATH = "/srv/app/storage/logs/server-console.log";

const SOURCE_ENTRY_CONTEXT = { distRequested: false } as const;
const DIST_ENTRY_CONTEXT = { distRequested: true } as const;

function createStartedReport(probe: ServerProbeResult): Extract<LaunchReport, { outcome: "started" }>
{
    return {
        outcome: "started",
        pid: 43210,
        url: "http://127.0.0.1:3000/",
        entryRelativePath: "main.ts",
        probe: probe,
        capturePath: CAPTURE_PATH,
        pidFilePath: "/srv/app/storage/server/server.pid",
        statusFilePath: "/srv/app/storage/server/server-status.json",
        logFiles: [
            "/srv/app/storage/logs/voltis.log",
            "/srv/app/storage/logs/http.log",
        ],
    };
}

function createBootFailedReport(options: {
    readonly exitCode: number | null;
    readonly captureTail: string;
}): Extract<LaunchReport, { outcome: "boot-failed" }>
{
    return {
        outcome: "boot-failed",
        exitCode: options.exitCode,
        captureTail: options.captureTail,
        capturePath: CAPTURE_PATH,
    };
}

function createReadinessTimedOutReport(options: {
    readonly childTerminated: boolean;
    readonly captureTail?: string;
}): Extract<LaunchReport, { outcome: "readiness-timed-out" }>
{
    return {
        outcome: "readiness-timed-out",
        waitedMs: 30_000,
        childTerminated: options.childTerminated,
        captureTail: options.captureTail ?? "",
        capturePath: CAPTURE_PATH,
    };
}

describe("LaunchReportRenderer", () => {
    describe("started — the success checklist", () => {
        test("renders the pid, the responding probe line, the entry, every log path, the capture path, and both manage hints — and returns success", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                createStartedReport({ outcome: "responded", statusCode: 200, latencyMs: 12 }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Server running — pid 43210");
            expect(harness.stdout()).toContain("HTTP responding at http://127.0.0.1:3000/ — 200, 12ms");
            expect(harness.stdout()).toContain("Entry: main.ts");
            expect(harness.stdout()).toContain("Log: /srv/app/storage/logs/voltis.log");
            expect(harness.stdout()).toContain("Log: /srv/app/storage/logs/http.log");
            expect(harness.stdout()).toContain(`Console capture: ${CAPTURE_PATH}`);
            expect(harness.stdout()).toContain("Manage it with");
            expect(harness.stdout()).toContain("bun voltis server:status");
            expect(harness.stdout()).toContain("bun voltis server:stop");

            // A clean start writes nothing to stderr — no warning, no error.
            expect(harness.stderr()).toBe("");
        });

        test("the status-file url and log paths are sanitised before echo — a crafted status file cannot inject escapes into the checklist", () => {
            // url and logFiles are read from the child's status file —
            // user-writable state at the echo boundary, exactly like the
            // probe reason the sibling describe pins.
            const harness = createRendererHarness();

            const report = {
                ...createStartedReport({ outcome: "responded", statusCode: 200, latencyMs: 9 }),
                url: "http://127.0.0.1:3000/\x1B]0;owned\x07",
                logFiles: ["/srv/app/storage/logs/\x1B[31mvoltis.log"],
            };

            const exitCode = harness.renderer.render(report, SOURCE_ENTRY_CONTEXT);

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("HTTP responding at http://127.0.0.1:3000/]0;owned — 200, 9ms");
            expect(harness.stdout()).toContain("Log: /srv/app/storage/logs/[31mvoltis.log");
            expect(harness.stdout()).not.toContain("\x1B");
            expect(harness.stdout()).not.toContain("\x07");
            expect(harness.stderr()).toBe("");
        });

        test("regression: the capture path, which comes from the directory the command runs in, is sanitised before echo", () => {
            const harness = createRendererHarness();

            const report = {
                ...createStartedReport({ outcome: "responded", statusCode: 200, latencyMs: 9 }),
                capturePath: "/srv/app\x1B]0;owned\x07/storage/logs/server-console.log",
            };

            harness.renderer.render(report, SOURCE_ENTRY_CONTEXT);

            expect(harness.stdout()).toContain("Console capture: /srv/app]0;owned/storage/logs/server-console.log");
            expect(harness.stdout()).not.toContain("\x1B");
            expect(harness.stdout()).not.toContain("\x07");
        });
    });

    describe("started — unreachable probe", () => {
        test("warns to verify reachability manually, naming the probe's reason — and STILL returns success, because the child's own status record already confirmed the process is up", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                createStartedReport({ outcome: "unreachable", reason: "connect ECONNREFUSED 127.0.0.1:3000" }),
                SOURCE_ENTRY_CONTEXT
            );

            // Contract, not accident: an unreachable probe on a "started"
            // report is a reachability warning, never a failed start — the
            // exit code must stay 0 so scripts don't tear down a healthy
            // instance over a probe that this machine could not route.
            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stderr()).toContain("verify reachability manually");
            expect(harness.stderr()).toContain("connect ECONNREFUSED 127.0.0.1:3000");

            // Branch pin: the responding line is the other arm of the probe render.
            expect(harness.stdout()).not.toContain("HTTP responding");

            // The rest of the checklist still renders around the warning.
            expect(harness.stdout()).toContain("Server running — pid 43210");
            expect(harness.stdout()).toContain("bun voltis server:stop");
        });

        test("the probe's failure reason is sanitised before echo — escape introducers are stripped, the printable remainder stays visible", () => {
            // The reason is a fetch error message echoing whatever the
            // network layer produced — untrusted text at the echo boundary.
            const harness = createRendererHarness();

            harness.renderer.render(
                createStartedReport({ outcome: "unreachable", reason: "\x1B]0;owned\x07 connection refused" }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(harness.stderr()).not.toContain("\x1B");
            expect(harness.stderr()).not.toContain("\x07");
            expect(harness.stderr()).toContain("]0;owned connection refused");
        });
    });

    describe("already-running — the single-instance refusal", () => {
        test("names the running pid on stderr, offers the inspect/stop hints, and returns failure", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                { outcome: "already-running", pid: 5150 },
                SOURCE_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("A server is already running from this directory (pid 5150).");
            expect(harness.stdout()).toContain("Inspect or stop it with");
            expect(harness.stdout()).toContain("bun voltis server:status");
            expect(harness.stdout()).toContain("bun voltis server:stop");

            // Branch pin: nothing on the refusal path claims a start happened.
            expect(harness.stdout()).not.toContain("Server running");
        });
    });

    describe("entry-missing — the guidance follows how the entry was selected", () => {
        test("with --dist requested, points at the missing compiled bundle and hints 'bun voltis build'", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                { outcome: "entry-missing", attemptedPath: "/srv/app/dist/main.compiled.js" },
                DIST_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The compiled bundle was not found at '/srv/app/dist/main.compiled.js'."
            );
            expect(harness.stdout()).toContain("Build it first with");
            expect(harness.stdout()).toContain("bun voltis build");
        });

        test("without --dist, reports a plain missing entry file — no build hint, since building would not create a source entry", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                { outcome: "entry-missing", attemptedPath: "/srv/app/main.ts" },
                SOURCE_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("Entry file not found at '/srv/app/main.ts'.");

            // Branch pin: the dist-specific guidance must not leak into the source-entry arm.
            expect(harness.stderr()).not.toContain("compiled bundle");
            expect(harness.stdout()).not.toContain("bun voltis build");
        });
    });

    describe("boot-failed — the child died before publishing its status record", () => {
        test("a known child exit code is named in the failure line, and the command fails", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                createBootFailedReport({ exitCode: 7, captureTail: "" }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The server exited during boot (exit code 7) — nothing is left running."
            );
        });

        test("a null exit code — the child's exit settled without a usable code — renders the failure line without inventing one", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                createBootFailedReport({ exitCode: null, captureTail: "" }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("The server exited during boot — nothing is left running.");
            expect(harness.stderr()).not.toContain("exit code");
        });

        test("exit code 0 still renders as '(exit code 0)' — the null check is identity, not truthiness", () => {
            // Type-domain probe: 0 is falsy, and a truthiness check on
            // `report.exitCode` would silently misrender a child that
            // exited cleanly during boot as a codeless exit.
            const harness = createRendererHarness();

            harness.renderer.render(
                createBootFailedReport({ exitCode: 0, captureTail: "" }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(harness.stderr()).toContain(
                "The server exited during boot (exit code 0) — nothing is left running."
            );
        });
    });

    describe("readiness-timed-out — the child never confirmed readiness in the budget", () => {
        test("a terminated child reports the wait budget and that nothing is left running — and the command fails", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                createReadinessTimedOutReport({ childTerminated: true }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("did not become ready within 30000ms");
            expect(harness.stderr()).toContain("it was shut down again; nothing is left running.");
        });

        test("a child that could not be confirmed terminated says so and tells the operator to check for a survivor", () => {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                createReadinessTimedOutReport({ childTerminated: false }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("could not be confirmed terminated");
            expect(harness.stderr()).toContain("check for a surviving process manually");

            // Branch pin: the all-clear phrasing belongs only to the terminated arm.
            expect(harness.stderr()).not.toContain("nothing is left running");
        });

        test("a timed-out launch renders its capture tail through the same path as a boot failure", () => {
            const harness = createRendererHarness();

            harness.renderer.render(
                createReadinessTimedOutReport({
                    childTerminated: true,
                    captureTail: "still compiling the dependency map",
                }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(harness.stderr()).toContain("Child output:");
            expect(harness.stderr()).toContain("still compiling the dependency map");
            expect(harness.stdout()).toContain(`Full output: ${CAPTURE_PATH}`);
        });
    });

    describe("the child's captured output", () => {
        test("a multi-line capture tail is emitted line by line — each tail line lands on its own stderr line, and the full-capture pointer follows", () => {
            // Regression: sanitising the WHOLE tail in one pass strips its
            // newlines along with the other control characters, flattening
            // the child's multi-line boot banner into a single unreadable
            // line. The tail must be split first and sanitised per line.
            const harness = createRendererHarness();
            const firstTailLine = "BootError: APP_KEY is missing";
            const secondTailLine = "    at bootApplication (main.ts:12:9)";

            harness.renderer.render(
                createBootFailedReport({ exitCode: 1, captureTail: `${firstTailLine}\n${secondTailLine}` }),
                SOURCE_ENTRY_CONTEXT
            );

            const stderrLines = harness.stderr().split("\n");

            expect(harness.stderr()).toContain("Child output:");
            expect(stderrLines).toContain(firstTailLine);
            expect(stderrLines).toContain(secondTailLine);
            expect(harness.stdout()).toContain(`Full output: ${CAPTURE_PATH}`);
        });

        test("escape introducers inside a tail line are stripped, leaving the printable remainder visible on its own line", () => {
            // The tail is verbatim child stdout — a crashing boot often
            // dumps coloured output, and the escapes must not reach the
            // operator's terminal raw.
            const harness = createRendererHarness();

            harness.renderer.render(
                createBootFailedReport({ exitCode: 1, captureTail: "\x1B[31mboot panic\x1B[0m\nsecond line" }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(harness.stderr()).not.toContain("\x1B");

            const stderrLines = harness.stderr().split("\n");

            expect(stderrLines).toContain("[31mboot panic[0m");
            expect(stderrLines).toContain("second line");
        });

        test("an empty capture tail skips the 'Child output:' header but still points at the full capture file", () => {
            const harness = createRendererHarness();

            harness.renderer.render(
                createBootFailedReport({ exitCode: 1, captureTail: "" }),
                SOURCE_ENTRY_CONTEXT
            );

            expect(harness.stderr()).not.toContain("Child output:");
            expect(harness.stdout()).toContain(`Full output: ${CAPTURE_PATH}`);
        });
    });
});

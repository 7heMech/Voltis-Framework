import { describe, expect, test } from "bun:test";

import { defaultConsoleConfig } from "@voltis/modules/Console/Config/ConsoleConfig";
import { ConsoleKernel } from "@voltis/modules/Console/ConsoleKernel";
import type { ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { FrameworkCommandRegistry } from "@voltis/modules/Console/Registry/FrameworkCommandRegistry";

/**
 * Kernel routing and exit-code coverage — the dispatch behaviours
 * previously pinned by the retired CommandDispatcher suite, at their
 * new home. Exit-code contract: bare `voltis` is the list view (0),
 * `--help` renders help (0), an unknown command fails (1), and a known
 * command given bad input is INVALID (2).
 *
 * Every case here short-circuits before a command runs, so no compile
 * or bun-build side effects can occur.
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

function createKernel(streams: ConsoleIoStreams): ConsoleKernel
{
    return new ConsoleKernel({
        basePath: "/tmp",
        frameworkCommandRegistry: FrameworkCommandRegistry.standard(),
        consoleConfig: { ...defaultConsoleConfig, banner: false },
        streams: streams,
    });
}

describe("ConsoleKernel", () => {
    describe("handle — list view", () => {
        test("no arguments renders the command list and exits 0", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle([]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("Available commands");
            expect(captured.stdout()).toContain("build");
            expect(captured.stdout()).toContain("compile");
        });

        test("the explicit `list` command renders the same view and exits 0", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["list"]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("Available commands");
        });

        test("a bare --help (no command) falls through to the list view and exits 0", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            for (const helpFlag of ["--help", "-h"])
            {
                const exitCode = await kernel.handle([helpFlag]);

                expect(exitCode).toBe(0);
            }
        });
    });

    describe("handle — per-command help", () => {
        test("`build --help` renders usage without running the build and exits 0", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["build", "--help"]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("voltis build");
            expect(captured.stdout()).toContain("--minify");
        });
    });

    describe("handle — unknown commands exit 1", () => {
        test("an unknown command reports it is not defined and exits 1", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["frobnicate"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("\"frobnicate\" is not defined");
        });

        test("a near-miss offers a did-you-mean suggestion for the real command", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            // "buil" is one edit away from "build" — inside the suggestion threshold.
            const exitCode = await kernel.handle(["buil"]);

            expect(exitCode).toBe(1);
            expect(captured.stdout()).toContain("build");
        });
    });

    describe("handle — parse failures exit 2 (INVALID), before the command runs", () => {
        test("a value-expecting option without a value renders the issue + usage and exits 2", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["build", "--outdir"]);

            expect(exitCode).toBe(2);
            expect(captured.stderr()).toContain("expects a value");
            expect(captured.stdout()).toContain("Usage: voltis build");
        });

        test("an unknown flag on a known command renders the issue and exits 2", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["build", "--frobnicate"]);

            expect(exitCode).toBe(2);
            expect(captured.stderr()).toContain("--frobnicate");
        });
    });

    describe("call — programmatic invocation", () => {
        test("returns the exit code without printing through process streams", async () => {
            const captured = createCapturedStreams();
            const kernel = createKernel(captured.streams);

            const result = await kernel.call("frobnicate");

            expect(result.exitCode).toBe(1);
        });
    });
});

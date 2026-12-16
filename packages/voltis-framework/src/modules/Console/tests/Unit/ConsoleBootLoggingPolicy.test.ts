import { describe, expect, test } from "bun:test";

import { ConsoleBootLoggingPolicy } from "#voltis/modules/Console/ConsoleBootLoggingPolicy";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";

/**
 * The argv → console-log-floor mapping used by `Application.bootForCommand()`:
 * one-shot command boots cap the console transport (file transports always
 * keep the full boot log), the long-running commands (`serve` and
 * `queue:work`) keep the full terminal narrative, and the global verbosity
 * flags raise the cap per run.
 */
describe("ConsoleBootLoggingPolicy", () => {
    describe("serve keeps the full narrative", () => {
        test("a serve dispatch returns no floor — the terminal is the dev server console", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["serve"])).toBeNull();
        });

        test("serve short-circuits before the verbosity mapping — even --quiet leaves serve unfloored", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["serve", "--quiet"])).toBeNull();
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["-q", "serve"])).toBeNull();
        });

        test("only the exact token 'serve' matches — a similarly named command gets the command floor", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["serves"])).toBe(LogLevel.WARN);
        });

        test("an alias that expands to serve is not recognised — aliases resolve after boot, so the policy sees only the raw token", () => {
            // The alias table lives on the booted app's console kernel, but
            // this policy runs BEFORE boot by necessity. An aliased serve
            // therefore boots with the command floor — the canonical
            // `voltis serve` (what the packaged scripts use) is unaffected.
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["s"])).toBe(LogLevel.WARN);
        });
    });

    describe("queue:work keeps the full narrative, as serve does", () => {
        test("a queue:work dispatch returns no floor — its terminal is the worker's console, where each job's lines are read", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["queue:work"])).toBeNull();
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["queue:work", "--connection=database"])).toBeNull();
        });

        test("queue:work short-circuits before the verbosity mapping — even --quiet, before or after the command, leaves it unfloored", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["queue:work", "--quiet"])).toBeNull();
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["-q", "queue:work"])).toBeNull();
        });

        test("a detached queue:work is unfloored too — the suppression check, not the floor, decides its console", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["queue:work", "--detached", "--no-ansi"])).toBeNull();
        });

        test("only the exact token 'queue:work' matches — the queue's one-shot commands get the command floor", () => {
            for (const commandName of ["queue:works", "queue:wor", "queue:start", "queue:stop", "queue:retry", "queue:failed", "QUEUE:WORK"])
            {
                expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor([commandName])).toBe(LogLevel.WARN);
            }
        });

        test("queue:work as a value after another command is not the command — only the first token after the global flags is", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["calendar:sync", "queue:work"])).toBe(LogLevel.WARN);
        });
    });

    describe("command dispatches map the global verbosity flags onto the floor", () => {
        test("a plain command run floors the console transport at WARN — boot noise is suppressed, failures stay visible", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["calendar:sync", "--dry-run"])).toBe(
                LogLevel.WARN
            );
        });

        test("--quiet floors at ERROR — quiet silences noise, never failures", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["calendar:sync", "--quiet"])).toBe(
                LogLevel.ERROR
            );
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["-q", "calendar:sync"])).toBe(
                LogLevel.ERROR
            );
        });

        test("-v restores INFO boot narrative", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["calendar:sync", "-v"])).toBe(
                LogLevel.INFO
            );
        });

        test("-vv and -vvv remove the floor entirely — the configured level decides", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["calendar:sync", "-vv"])).toBeNull();
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["calendar:sync", "-vvv"])).toBeNull();
        });

        test("--quiet beats -vvv, matching the global-flag extractor's quiet-wins rule", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["calendar:sync", "-vvv", "--quiet"])).toBe(
                LogLevel.ERROR
            );
        });

        test("global flags before the command name are recognised — position does not matter", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["-v", "calendar:sync"])).toBe(
                LogLevel.INFO
            );
        });

        test("a -v after the -- terminator is a positional value, not a verbosity flag", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(["some:cmd", "--", "-v"])).toBe(
                LogLevel.WARN
            );
        });

        test("empty argv gets the command floor — entry points substitute ['serve'] for no-argument runs before the policy sees them", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportFloor([])).toBe(LogLevel.WARN);
        });
    });

    /**
     * The detached suppression check: a `serve --detached` child (spawned
     * by `server:start`) and a `queue:work --detached` child (spawned by
     * `queue:start`) write to a capture file nobody tails, so their console
     * log transport is switched off entirely. File transports are untouched
     * — suppression only ever silences the terminal copy, never the record.
     */
    describe("resolveConsoleTransportSuppression — only a detached child of a long-running command is suppressed", () => {
        test("serve --detached suppresses the console transport — its stdout is a capture file, not a terminal", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["serve", "--detached"])).toBe(true);
        });

        test("a foreground serve is never suppressed — the terminal IS the dev server console", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["serve"])).toBe(false);
        });

        test("only the long-running commands qualify — another command carrying a --detached token keeps its console transport", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["build", "--detached"])).toBe(false);
        });

        test("a --detached after the -- terminator is a positional value, not the detached flag", () => {
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["serve", "--", "--detached"])
            ).toBe(false);
        });

        test("global flags before the command token are extracted first — the scan still finds serve and --detached", () => {
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["--quiet", "serve", "--detached"])
            ).toBe(true);
        });

        test("empty argv is never suppressed", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression([])).toBe(false);
        });

        test("the exact vector server:start spawns its child with is recognised — --no-ansi is a global flag and never hides --detached", () => {
            // Pins the producer/consumer agreement: DetachedServerLauncher
            // spawns `<entry> serve --detached --no-ansi`, and this policy
            // must recognise that vector after global-flag extraction.
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["serve", "--detached", "--no-ansi"])
            ).toBe(true);
        });

        test("queue:work --detached suppresses the console transport — the supervisor's worker writes to a capture file, not a terminal", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["queue:work", "--detached"])).toBe(true);
        });

        test("a foreground queue:work is never suppressed — the terminal is the worker's console", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["queue:work"])).toBe(false);
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["queue:work", "--connection=database", "--max-jobs=5"])
            ).toBe(false);
        });

        test("the exact vector queue:start spawns each worker with is recognised, whatever worker options follow --detached", () => {
            // Pins the producer/consumer agreement: QueueSupervisor spawns
            // `<entry> queue:work --detached --no-ansi` followed by the
            // options queue:start was given, and this policy must
            // recognise that vector after global-flag extraction.
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression([
                    "queue:work",
                    "--detached",
                    "--no-ansi",
                    "--connection=database",
                    "--queue=high,low",
                    "--max-jobs=500",
                    "--max-seconds=3600",
                ])
            ).toBe(true);
        });

        test("--detached is found wherever it stands among queue:work's options, a global flag before the command included", () => {
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["queue:work", "--check", "--queue=high", "--detached"])
            ).toBe(true);
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["--no-ansi", "queue:work", "--detached"])
            ).toBe(true);
        });

        test("a queue:work --detached after the -- terminator is a positional value, not the detached flag", () => {
            expect(
                ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["queue:work", "--", "--detached"])
            ).toBe(false);
        });

        test("queue:start --detached keeps its console transport — it is a one-shot launcher, not the worker it starts", () => {
            expect(ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["queue:start", "--detached"])).toBe(false);
        });

        test("only the exact token --detached counts — a value spelled after it, or a near spelling, does not", () => {
            for (const detachedLookalike of ["--detached=true", "--detach", "-detached", "--DETACHED"])
            {
                expect(
                    ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(["queue:work", detachedLookalike])
                ).toBe(false);
            }
        });
    });
});

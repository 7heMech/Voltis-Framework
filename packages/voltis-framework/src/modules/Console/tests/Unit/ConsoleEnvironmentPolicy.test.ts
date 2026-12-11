import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ConsoleConfigShape } from "#voltis/modules/Console/Config/ConsoleConfig";
import { ConsoleEnvironmentPolicy } from "#voltis/modules/Console/Invocation/ConsoleEnvironmentPolicy";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import type { GlobalFlagSet } from "#voltis/modules/Console/Parsing/GlobalFlagExtractor";

/**
 * The policy probes `process.stdin.isTTY` / `process.stdout.isTTY`
 * directly (that TTY grounding is part of its contract), so the tests
 * pin each stream's `isTTY` to a known value and restore the original
 * property descriptor after every test. Under a test runner both
 * streams are usually pipes, which would otherwise mask every
 * flag/config-driven case behind the non-TTY gate.
 */

type TtyRestore = () => void;

const pendingTtyRestores: TtyRestore[] = [];

function forceTtyState(stream: NodeJS.ReadStream | NodeJS.WriteStream, isTty: boolean): void
{
    const target = stream as unknown as Record<string, unknown>;
    const originalDescriptor = Object.getOwnPropertyDescriptor(target, "isTTY");

    Object.defineProperty(target, "isTTY", { value: isTty, configurable: true, writable: true });

    pendingTtyRestores.push(() => {
        if (originalDescriptor === undefined)
        {
            Reflect.deleteProperty(target, "isTTY");

            return;
        }

        Object.defineProperty(target, "isTTY", originalDescriptor);
    });
}

function givenTtyStreams(stdinIsTty: boolean, stdoutIsTty: boolean): void
{
    forceTtyState(process.stdin, stdinIsTty);
    forceTtyState(process.stdout, stdoutIsTty);
}

function createFlags(overrides: Partial<GlobalFlagSet> = {}): GlobalFlagSet
{
    return {
        help: false,
        version: false,
        noInteraction: false,
        verbosity: Verbosity.Normal,
        ansiMode: null,
        ...overrides,
    };
}

function createConsoleConfig(overrides: Partial<ConsoleConfigShape> = {}): ConsoleConfigShape
{
    return {
        ansi: AnsiMode.Auto,
        interactive: true,
        banner: true,
        ...overrides,
    };
}

describe("ConsoleEnvironmentPolicy", () => {
    afterEach(() => {
        for (const restoreTtyState of pendingTtyRestores)
        {
            restoreTtyState();
        }

        pendingTtyRestores.length = 0;
    });

    describe("interactive resolution — every gate must open", () => {
        test("interactivity is on when flags allow it, config allows it, and both stdin and stdout are TTYs", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(createFlags(), createConsoleConfig());

            expect(preferences.interactive).toBe(true);
        });

        test("--no-interaction forces interactivity off even when config and both TTYs allow it", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(
                createFlags({ noInteraction: true }),
                createConsoleConfig()
            );

            expect(preferences.interactive).toBe(false);
        });

        test("--quiet forces interactivity off — a quiet run never prompts", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(
                createFlags({ verbosity: Verbosity.Quiet }),
                createConsoleConfig()
            );

            expect(preferences.interactive).toBe(false);
        });

        test("console.interactive === false disables interactivity as a deployment default", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(
                createFlags(),
                createConsoleConfig({ interactive: false })
            );

            expect(preferences.interactive).toBe(false);
        });

        test("a non-TTY stdin disables interactivity — a CI pipe must never hang on a prompt", () => {
            givenTtyStreams(false, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(createFlags(), createConsoleConfig());

            expect(preferences.interactive).toBe(false);
        });

        test("a non-TTY stdout disables interactivity even when stdin is a TTY", () => {
            givenTtyStreams(true, false);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(createFlags(), createConsoleConfig());

            expect(preferences.interactive).toBe(false);
        });

        test("a null console config (the bootless tier) defaults the config gate to interactive", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(createFlags(), null);

            expect(preferences.interactive).toBe(true);
        });

        test("raised verbosity (-v through -vvv) keeps interactivity on — only Quiet sits below the gate", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            for (const raisedVerbosity of [Verbosity.Verbose, Verbosity.VeryVerbose, Verbosity.Debug])
            {
                const preferences = policy.resolve(
                    createFlags({ verbosity: raisedVerbosity }),
                    createConsoleConfig()
                );

                expect(preferences.interactive).toBe(true);
            }
        });
    });

    describe("ansi mode resolution — flags beat config beats Auto", () => {
        test("--no-ansi beats a configured console.ansi of Always", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(
                createFlags({ ansiMode: AnsiMode.Never }),
                createConsoleConfig({ ansi: AnsiMode.Always })
            );

            expect(preferences.ansiMode).toBe(AnsiMode.Never);
        });

        test("--ansi beats a configured console.ansi of Never", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(
                createFlags({ ansiMode: AnsiMode.Always }),
                createConsoleConfig({ ansi: AnsiMode.Never })
            );

            expect(preferences.ansiMode).toBe(AnsiMode.Always);
        });

        test("the configured console.ansi applies when no ansi flag was passed", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(
                createFlags(),
                createConsoleConfig({ ansi: AnsiMode.Never })
            );

            expect(preferences.ansiMode).toBe(AnsiMode.Never);
        });

        test("falls back to Auto when neither an ansi flag nor a console config supplies a mode", () => {
            givenTtyStreams(true, true);

            // No environment veto injected — hermetic against the test
            // machine's own NO_COLOR / terminal state.
            const policy = new ConsoleEnvironmentPolicy(() => false);

            const preferences = policy.resolve(createFlags(), null);

            expect(preferences.ansiMode).toBe(AnsiMode.Auto);
        });

        test("ansi mode and interactivity are independent — --no-ansi leaves an interactive run interactive", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const preferences = policy.resolve(
                createFlags({ ansiMode: AnsiMode.Never }),
                createConsoleConfig()
            );

            expect(preferences.interactive).toBe(true);
            expect(preferences.ansiMode).toBe(AnsiMode.Never);
        });
    });

    describe("environment colour veto — NO_COLOR and friends via chalk's detection", () => {
        test("an environment veto downgrades Auto to Never — a TTY with NO_COLOR set stays colour-free", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy(() => true);

            const preferences = policy.resolve(createFlags(), createConsoleConfig({ ansi: AnsiMode.Auto }));

            expect(preferences.ansiMode).toBe(AnsiMode.Never);
        });

        test("no veto leaves Auto untouched — the io still decides per stream", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy(() => false);

            const preferences = policy.resolve(createFlags(), createConsoleConfig({ ansi: AnsiMode.Auto }));

            expect(preferences.ansiMode).toBe(AnsiMode.Auto);
        });

        test("--ansi beats the veto — an explicit per-run flag outranks the environment", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy(() => true);

            const preferences = policy.resolve(
                createFlags({ ansiMode: AnsiMode.Always }),
                createConsoleConfig({ ansi: AnsiMode.Auto })
            );

            expect(preferences.ansiMode).toBe(AnsiMode.Always);
        });

        test("a configured console.ansi of Always is deliberate intent — the veto only ever downgrades Auto", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy(() => true);

            const preferences = policy.resolve(createFlags(), createConsoleConfig({ ansi: AnsiMode.Always }));

            expect(preferences.ansiMode).toBe(AnsiMode.Always);
        });
    });

    describe("verbosity passthrough", () => {
        test("the flag-extracted verbosity flows through unchanged for every level", () => {
            givenTtyStreams(true, true);
            const policy = new ConsoleEnvironmentPolicy();

            const allVerbosityLevels: readonly Verbosity[] = [
                Verbosity.Quiet,
                Verbosity.Normal,
                Verbosity.Verbose,
                Verbosity.VeryVerbose,
                Verbosity.Debug,
            ];

            for (const verbosityLevel of allVerbosityLevels)
            {
                const preferences = policy.resolve(
                    createFlags({ verbosity: verbosityLevel }),
                    createConsoleConfig()
                );

                expect(preferences.verbosity).toBe(verbosityLevel);
            }
        });
    });

    describe("environment isolation (drift guard over the real source)", () => {
        test("the policy never reads process.env or Bun.env — flags, config, and the TTY probe are its only inputs", () => {
            // NO_COLOR and friends are chalk's business during its own
            // capability detection; the policy's documented contract is
            // that it stays out of the environment entirely. Comment
            // lines are excluded because the source's own JSDoc names
            // `process.env` while stating this exact contract.
            const policySourcePath = fileURLToPath(
                new URL("../../Invocation/ConsoleEnvironmentPolicy.ts", import.meta.url)
            );
            const policySource = readFileSync(policySourcePath, "utf-8");

            const codeLines = policySource.split("\n").filter((line) => {
                const trimmedLine = line.trim();

                return trimmedLine.startsWith("//") === false
                    && trimmedLine.startsWith("*") === false
                    && trimmedLine.startsWith("/*") === false;
            });

            for (const codeLine of codeLines)
            {
                expect(codeLine.includes("process.env")).toBe(false);
                expect(codeLine.includes("Bun.env")).toBe(false);
            }
        });
    });
});

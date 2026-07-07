import { describe, expect, spyOn, test } from "bun:test";
import { Command } from "@voltis/modules/Console/Command";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { Application } from "@voltis/modules/System/main";
import { setCompiledArtefacts, type CompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Black-box coverage of the console channel's assembled surface: a real
 * `Application.boot()` over the console-app fixture, then dispatch through
 * the public `app.handleCommand()` / `app.callCommand()` entry points only.
 * No socket is ever bound — console commands run without `run()`.
 *
 * What only this tier can prove: command source scan → manifest compile →
 * class load → constructor DI → method injection → exit code, end to end
 * through a real boot. The fixture's `ledger:record` command echoes a
 * receipt computed by its constructor-injected `LedgerJournal`, so the
 * stdout assertion pins that the REAL service resolved and ran — a wrong
 * or missing injection could not produce `recorded entry:<amount>`.
 *
 * Exit-code contract (the console channel's vocabulary): 0 success,
 * 1 failure (runtime errors, unknown commands), 2 INVALID (a known
 * command given bad input).
 */
const fixtureName = "console-app";

type DispatchOutcome = {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
};

/**
 * Boot the fixture through the harness. The pre-config boot lines log
 * through the framework's default console logger (the fixture's silent
 * `null` transport only takes over once config is loaded), so console.log
 * is muted for the duration of the boot to keep test output readable.
 */
async function bootConsoleApp(): Promise<FeatureApp>
{
    const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

    try
    {
        return await FeatureApp.boot(fixtureName);
    }
    finally
    {
        consoleLogSpy.mockRestore();
    }
}

/**
 * Dispatch one argv through the booted app while capturing the REAL
 * process streams — the console kernel writes through process.stdout /
 * process.stderr on the application tier, so capturing here observes the
 * channel exactly where an operator would. Streams are always restored
 * before assertions run, so a failing expectation still reports normally.
 */
async function dispatch(application: Application, argumentVector: readonly string[]): Promise<DispatchOutcome>
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutSpy = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array): boolean =>
    {
        stdoutText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stdout.write);

    const stderrSpy = spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array): boolean =>
    {
        stderrText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stderr.write);

    try
    {
        const exitCode = await application.handleCommand(argumentVector);

        return { exitCode: exitCode, stdout: stdoutText, stderr: stderrText };
    }
    finally
    {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
    }
}

describe("Console command dispatch through a booted application (feature)", () => {
    FeatureTestHarness.installIsolation({
        envVars: ["APP_NAME", "APP_HOSTNAME", "APP_PORT", "APP_KEY", "APP_PREVIOUS_KEYS"],
    });

    describe("dispatching an auto-discovered command", () => {
        test("handleCommand() resolves a manifest-discovered command, parses its argument and flag, injects the module service through the constructor, and exits 0", async () => {
            const featureApp = await bootConsoleApp();

            const outcome = await dispatch(featureApp.app, ["ledger:record", "42", "--dry-run"]);

            expect(outcome.exitCode).toBe(0);

            // The receipt is computed by the constructor-injected LedgerJournal
            // (`entry:` prefix lives only in that service) — its presence on
            // stdout is the constructor-DI proof, not just a zero exit code.
            expect(outcome.stdout).toContain("recorded entry:42");

            // The flag actually parsed: the dry-run branch printed its line.
            expect(outcome.stdout).toContain("Dry run — nothing persisted.");

            expect(outcome.stderr).toBe("");
        });

        test("argument values round-trip byte-for-byte through argv → parse → DI → stdout — an emoji amount is never mangled", async () => {
            // "🙂💸" is two astral code points (four UTF-16 code units): any
            // length-based slicing or lossy re-encoding between argv and the
            // output stream would corrupt it. The assembled pipeline must
            // treat argv values as opaque strings end to end.
            const featureApp = await bootConsoleApp();

            const outcome = await dispatch(featureApp.app, ["ledger:record", "🙂💸"]);

            expect(outcome.exitCode).toBe(0);
            expect(outcome.stdout).toContain("recorded entry:🙂💸");
        });
    });

    describe("declared validation through the full stack", () => {
        test("a declared `static validation` rejects bad input with exit 2 (INVALID) — and the rejection comes from the validation layer, not the argv parser", async () => {
            const featureApp = await bootConsoleApp();

            const outcome = await dispatch(featureApp.app, ["ledger:audit", "1897"]);

            expect(outcome.exitCode).toBe(2);

            // Pin the failure path: the ValidationException render prints
            // "Invalid input:" with per-field messages. A parse-issue
            // rejection (the other exit-2 producer) prints the issue plus a
            // "Usage:" hint instead — assert both signals so this test fails
            // if the fixture ever trips the wrong branch.
            expect(outcome.stderr).toContain("Invalid input:");
            expect(outcome.stderr).toContain("year: Must be at least 2000.");
            expect(outcome.stdout).not.toContain("Usage:");

            // handle() never ran — validation gates the handler.
            expect(outcome.stdout).not.toContain("audited");
        });

        test("the same declared validation admits a valid year — the command runs and exits 0", async () => {
            const featureApp = await bootConsoleApp();

            const outcome = await dispatch(featureApp.app, ["ledger:audit", "2024"]);

            expect(outcome.exitCode).toBe(0);
            expect(outcome.stdout).toContain("audited 2024");
            expect(outcome.stderr).toBe("");
        });
    });

    describe("failure paths through the default handler floor", () => {
        test("a command whose handle() throws a plain Error exits 1 and the default console handler renders `name: message` to stderr", async () => {
            const featureApp = await bootConsoleApp();

            const outcome = await dispatch(featureApp.app, ["ledger:crash"]);

            expect(outcome.exitCode).toBe(1);

            // The default handler's unexpected-error rendering is
            // `${error.name}: ${error.message}` — pinning the full line
            // distinguishes this floor from a deliberate fail() (message
            // only) and from a validation render ("Invalid input:").
            expect(outcome.stderr).toContain("Error: the ledger store is corrupted");
        });

        test("an unknown command name exits 1 with the not-defined error on stderr", async () => {
            const featureApp = await bootConsoleApp();

            const outcome = await dispatch(featureApp.app, ["ledger:missing"]);

            expect(outcome.exitCode).toBe(1);
            expect(outcome.stderr).toContain('Command "ledger:missing" is not defined.');
        });
    });

    describe("programmatic invocation", () => {
        test("callCommand() returns { exitCode: 0 } and the command's output flows through the same console pipeline", async () => {
            const featureApp = await bootConsoleApp();

            let stdoutText = "";
            const stdoutSpy = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array): boolean =>
            {
                stdoutText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

                return true;
            }) as typeof process.stdout.write);

            let result: { readonly exitCode: number };

            try
            {
                result = await featureApp.app.callCommand("ledger:record", ["7"]);
            }
            finally
            {
                stdoutSpy.mockRestore();
            }

            expect(result).toEqual({ exitCode: 0 });
            expect(stdoutText).toContain("recorded entry:7");
        });

        test("callCommand() accepts the command class reference — the name derives from the class's own signature", async () => {
            const featureApp = await bootConsoleApp();
            const { RecordEntryCommand } = await import(
                "../fixtures/console-app/modules/Ledger/Interface/Commands/RecordEntryCommand"
            );

            const result = await featureApp.app.callCommand(RecordEntryCommand, ["7"]);

            expect(result).toEqual({ exitCode: 0 });
        });

        test("callCommand() with a class whose command is not registered resolves the derived name through the normal unknown-command path (exit 1)", async () => {
            const featureApp = await bootConsoleApp();

            class UnregisteredCommand extends Command
            {
                public static readonly signature = defineSignature("ledger:unregistered");

                public async handle(): Promise<number>
                {
                    return 0;
                }
            }

            const result = await featureApp.app.callCommand(UnregisteredCommand, []);

            expect(result.exitCode).toBe(1);
        });
    });

    describe("the list view", () => {
        test("handleCommand(['list']) exits 0 and lists framework commands alongside the manifest-discovered userland commands with their descriptions", async () => {
            const featureApp = await bootConsoleApp();

            const outcome = await dispatch(featureApp.app, ["list"]);

            expect(outcome.exitCode).toBe(0);
            expect(outcome.stdout).toContain("Available commands");

            // Framework tier is present…
            expect(outcome.stdout).toContain("build");

            // …and all three manifest-discovered commands render with the
            // descriptions extracted into the manifest (list never loads the
            // command classes; the description can only come from the manifest).
            expect(outcome.stdout).toContain("ledger:audit");
            expect(outcome.stdout).toContain("ledger:crash");
            expect(outcome.stdout).toContain("ledger:record");
            expect(outcome.stdout).toContain("Record one ledger entry.");
        });
    });

    describe("a production bundle without the embedded manifest", () => {
        test("dispatching a userland command warns about the stale bundle instead of a bare unknown-command error", async () => {
            const featureApp = await bootConsoleApp();

            // Simulates a bundle produced by an older build wrapper:
            // compiled artefacts installed, but no commandManifestPayload.
            // The app must not scan the filesystem (the source tree is not
            // deployed beside a real bundle) — commands go unavailable
            // WITH a diagnosis, never silently.
            const staleArtefacts: CompiledArtefacts = {
                classRegistry: {
                    byClassKey: new Map(),
                    byConstructor: new Map(),
                    moduleEntries: [],
                },
                dependencyMapPayload: {
                    schemaVersion: 2,
                    basePath: "/app",
                    entries: [],
                },
                applicationBasePath: "/app",
            };
            setCompiledArtefacts(staleArtefacts);

            const outcome = await dispatch(featureApp.app, ["ledger:record", "42"]);

            expect(outcome.exitCode).toBe(1);
            expect(outcome.stderr).toContain('Command "ledger:record" is not defined.');
            expect(outcome.stderr).toContain("embeds no command manifest");
            expect(outcome.stderr).toContain("voltis build");
        });
    });

    describe("sequential boots of the same fixture", () => {
        test("a second boot after a full shutdown dispatches cleanly — no manifest cache or global state from the first boot poisons the re-boot", async () => {
            // First lifecycle: boot, dispatch, shut down. The dispatch writes
            // the command manifest cache under the fixture's storage/; the
            // harness shutdown removes storage/ so the fixture returns to its
            // committed state between lifecycles.
            const firstBoot = await bootConsoleApp();
            const firstOutcome = await dispatch(firstBoot.app, ["ledger:record", "1"]);

            expect(firstOutcome.exitCode).toBe(0);
            expect(firstOutcome.stdout).toContain("recorded entry:1");

            await firstBoot.shutdown();
            FeatureTestHarness.resetFrameworkGlobals();

            // Second lifecycle over the SAME fixture path: boot and dispatch
            // must succeed from scratch — a stale manifest or leaked global
            // would surface here as a failed resolution or a non-zero exit.
            const secondBoot = await bootConsoleApp();
            const secondOutcome = await dispatch(secondBoot.app, ["ledger:record", "2"]);

            expect(secondOutcome.exitCode).toBe(0);
            expect(secondOutcome.stdout).toContain("recorded entry:2");
        });
    });
});

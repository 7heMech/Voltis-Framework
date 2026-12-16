import { beforeEach, describe, expect, test } from "bun:test";

import { Command } from "#voltis/modules/Console/Command";
import { defaultConsoleConfig } from "#voltis/modules/Console/Config/ConsoleConfig";
import { ConsoleKernel, type ConsoleKernelOptions } from "#voltis/modules/Console/ConsoleKernel";
import { DuplicateCommandNameError } from "#voltis/modules/Console/Errors/DuplicateCommandNameError";
import { ConsoleExceptionHandler } from "#voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import type { ConsoleIoStreams } from "#voltis/modules/Console/Io/ConsoleIo";
import { CommandManifest } from "#voltis/modules/Console/Manifest/CommandManifest";
import { FrameworkCommandRegistry } from "#voltis/modules/Console/Registry/FrameworkCommandRegistry";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ArgumentKind } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import type { Application } from "#voltis/modules/System/Application";
import type { CommandClass } from "#voltis/modules/Console/Types/CommandClass";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Kernel routing and exit-code coverage — the dispatch behaviours
 * previously pinned by the retired CommandDispatcher suite, at their
 * new home. Exit-code contract: bare `voltis` is the list view (0),
 * `--help` renders help (0), an unknown command fails (1), and a known
 * command given bad input is INVALID (2).
 *
 * No case here ever runs a real framework command, so no compile or
 * bun-build side effects can occur: routing cases short-circuit before
 * dispatch, and the alias / exception-chain cases dispatch only the
 * throwaway probe commands declared in this file.
 */
function createKernel(streams: ConsoleIoStreams): ConsoleKernel
{
    return new ConsoleKernel({
        basePath: "/tmp",
        frameworkCommandRegistry: FrameworkCommandRegistry.standard(),
        consoleConfig: { ...defaultConsoleConfig, banner: false },
        streams: streams,
    });
}

function createKernelWith(streams: ConsoleIoStreams, overrides: Partial<ConsoleKernelOptions>): ConsoleKernel
{
    return new ConsoleKernel({
        basePath: "/tmp",
        frameworkCommandRegistry: FrameworkCommandRegistry.standard(),
        consoleConfig: { ...defaultConsoleConfig, banner: false },
        streams: streams,
        ...overrides,
    });
}

/**
 * The narrow container surface the kernel's dispatch path actually
 * touches: `resolve` constructs no-argument classes directly, and the
 * absent class metadata makes the invoker fall back to the fixed
 * `handle(input, context)` pair. Everything wider than this is real
 * container behaviour owned by the Container module's own tests.
 */
class FakeServiceContainer
{
    public async resolve<InstanceType>(token: new () => InstanceType): Promise<InstanceType>
    {
        return new token();
    }

    public findClassMetadataByConstructor(): null
    {
        return null;
    }

    // The kernel opens each invocation's request scope through the
    // container, so the fake honours that part of the contract with
    // real stores.
    public createRequestScopedInstanceStore(): RequestScopedInstanceStore
    {
        return new RequestScopedInstanceStore();
    }
}

function createFakeServiceContainer(): ServiceContainer
{
    return new FakeServiceContainer() as unknown as ServiceContainer;
}

/**
 * A container whose class-key loading fails the way a command file
 * with a broken import fails in dev: the dynamic import throws before
 * a constructor is ever returned.
 */
function createBrokenClassLoadingContainer(): ServiceContainer
{
    const container = {
        resolve: async function (): Promise<never>
        {
            throw new Error("unreachable — class loading fails first");
        },
        findClassMetadataByConstructor: function (): null
        {
            return null;
        },
        loadConstructorByClassKey: async function (): Promise<never>
        {
            throw new Error(
                "Cannot find module './PdfExporter' from 'modules/Reporting/Interface/Commands/ReportStatsCommand.ts'"
            );
        },
    };

    return container as unknown as ServiceContainer;
}

/**
 * A manifest whose single command carries a deliberately unloadable
 * `classKey`. Any path that tried to load the class would blow up, so
 * an invocation that succeeds against this manifest has provably
 * rendered from the serialised grammar alone.
 */
function createManifestWithUnloadableCommand(): CommandManifest
{
    return new CommandManifest({
        schemaVersion: 1,
        basePath: "/tmp/fake-app",
        entries: [
            {
                fileRelativePath: "modules/Reporting/Interface/Commands/ReportStatsCommand.ts",
                sha256Hash: "0".repeat(64),
                commands: [
                    {
                        commandName: "report:stats",
                        description: "Send usage statistics to a team.",
                        classKey: "modules/DoesNotExist/Nowhere.ts#MissingCommand",
                        className: "MissingCommand",
                        exportKind: ClassExportKind.NAMED,
                        registryNamedExportIdentifier: "MissingCommand",
                        promptForMissingInput: false,
                        signature: {
                            arguments: [
                                {
                                    name: "user",
                                    kind: ArgumentKind.Single,
                                    required: true,
                                    defaultValue: null,
                                    description: "The user id",
                                },
                            ],
                            options: [
                                {
                                    name: "to",
                                    shortcut: "t",
                                    takesValue: true,
                                    array: false,
                                    required: false,
                                    defaultValue: "ops",
                                    description: "Recipient team",
                                },
                            ],
                        },
                    },
                ],
            },
        ],
    });
}

/** A manifest holding one scanned command, `ScannedCommand`, named `commandName`. */
function manifestWithScannedCommandNamed(commandName: string): CommandManifest
{
    return new CommandManifest({
        schemaVersion: 1,
        basePath: "/tmp/fake-app",
        entries: [
            {
                fileRelativePath: "modules/Ops/Interface/Commands/ScannedCommand.ts",
                sha256Hash: "0".repeat(64),
                commands: [
                    {
                        commandName: commandName,
                        description: null,
                        classKey: "modules/Ops/Interface/Commands/ScannedCommand.ts#ScannedCommand",
                        className: "ScannedCommand",
                        exportKind: ClassExportKind.NAMED,
                        registryNamedExportIdentifier: "ScannedCommand",
                        promptForMissingInput: false,
                        signature: { arguments: [], options: [] },
                    },
                ],
            },
        ],
    });
}

// ── Exception-chain probes ───────────────────────────────────────────
// Run counters let the precedence tests assert which layer fired AND
// which layers never ran. Reset in the owning describe's beforeEach.

let perCommandRenderRunCount = 0;
let globalRenderRunCount = 0;
let aliasTargetRunCount = 0;

class ChainProbeError extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "ChainProbeError";
    }
}

class PerCommandRenderHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }

    public override async render(): Promise<number | null>
    {
        perCommandRenderRunCount += 1;

        return 21;
    }
}

class GlobalRenderHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }

    public override async render(): Promise<number | null>
    {
        globalRenderRunCount += 1;

        return 22;
    }
}

class CrashingReportGlobalHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        throw new Error("handler exploded mid-report");
    }
}

/** Reports successfully, then crashes while rendering — the original's log entry is already written when the crash escapes. */
class CrashingRenderGlobalHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.error("recorded by the global handler");
    }

    public override async render(): Promise<number | null>
    {
        throw new Error("handler exploded mid-render");
    }
}

/**
 * `writeConsoleExceptionReport` only null-checks the application before
 * writing through the global logger — a structural stand-in is enough
 * to open the log path in a unit test.
 */
function createFakeApplication(): Application
{
    return {} as unknown as Application;
}

/** Reports (suppressed) but leaves the base `render()` returning null. */
class ReportingOnlyPerCommandHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }
}

class AliasTargetCommand extends Command
{
    public static readonly signature = defineSignature("alias:target");
    public static readonly description = "Alias-expansion probe target.";

    public handle(): number
    {
        aliasTargetRunCount += 1;

        return Command.SUCCESS;
    }
}

class ChainExplodingCommand extends Command
{
    public static readonly signature = defineSignature("chain:explode");

    public handle(): void
    {
        throw new ChainProbeError("kernel chain probe boom");
    }
}

class ChainExplodingOwnHandlerCommand extends Command
{
    public static readonly signature = defineSignature("chain:explode-own");
    public static override readonly exceptionHandler = PerCommandRenderHandler;

    public handle(): void
    {
        throw new ChainProbeError("kernel chain probe boom");
    }
}

class ChainReportingOnlyCommand extends Command
{
    public static readonly signature = defineSignature("chain:reporting-only");
    public static override readonly exceptionHandler = ReportingOnlyPerCommandHandler;

    public handle(): void
    {
        throw new ChainProbeError("reporting-only probe boom");
    }
}

class CollidingBuildCommand extends Command
{
    public static readonly signature = defineSignature("build");

    public handle(): void
    {
    }
}

class FirstDuplicateCommand extends Command
{
    public static readonly signature = defineSignature("dupe:name");

    public handle(): void
    {
    }
}

class SecondDuplicateCommand extends Command
{
    public static readonly signature = defineSignature("dupe:name");

    public handle(): void
    {
    }
}

/**
 * Every command name the queue's framework commands take: the job
 * commands, which need the booted application, and the supervisor's,
 * which run bootless.
 */
const QUEUE_COMMAND_NAMES: readonly string[] = [
    "queue:install-tables",
    "queue:work",
    "queue:failed",
    "queue:retry",
    "queue:stats",
    "queue:start",
    "queue:stop",
    "queue:restart",
    "queue:status",
];

/** A userland command class declaring `commandName`, as an app's own command would. */
function userlandCommandNamed(commandName: string): CommandClass
{
    return class UserlandQueueCommand extends Command
    {
        public static readonly signature = defineSignature(commandName);

        public handle(): void
        {
        }
    };
}

describe("ConsoleKernel", () => {
    describe("handle — list view", () => {
        test("no arguments renders the command list and exits 0", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle([]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("Available commands");
            expect(captured.stdout()).toContain("build");
            expect(captured.stdout()).toContain("compile");
        });

        test("the explicit `list` command renders the same view and exits 0", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["list"]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("Available commands");
        });

        test("a bare --help (no command) falls through to the list view and exits 0", async () => {
            const captured = CapturedConsoleStreams.create();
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
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["build", "--help"]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("voltis build");
            expect(captured.stdout()).toContain("--minify");
        });
    });

    describe("handle — unknown commands exit 1", () => {
        test("an unknown command reports it is not defined and exits 1", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["frobnicate"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("\"frobnicate\" is not defined");
        });

        test("a near-miss offers a did-you-mean suggestion for the real command", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            // "buil" is one edit away from "build" — inside the suggestion threshold.
            const exitCode = await kernel.handle(["buil"]);

            expect(exitCode).toBe(1);
            expect(captured.stdout()).toContain("build");
        });

        test("a bundle-without-manifest kernel appends rebuild guidance to the unknown-command error — a stale bundle must diagnose itself", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                compiledBundleLacksManifest: true,
            });

            const exitCode = await kernel.handle(["ledger:record"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain('Command "ledger:record" is not defined.');
            expect(captured.stderr()).toContain("embeds no command manifest");
            expect(captured.stderr()).toContain("voltis build");
        });

        test("without the bundle flag the unknown-command error carries no rebuild guidance", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            await kernel.handle(["ledger:record"]);

            expect(captured.stderr()).not.toContain("embeds no command manifest");
        });

        test("terminal control characters in the unknown name are stripped from the echo — crafted argv cannot inject escape sequences", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            // ESC ] 0 ; … BEL is an OSC window-title sequence; only its
            // printable remainder may reach the stream.
            const exitCode = await kernel.handle(["\u001B]0;pwned\u0007ghost"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain('Command "]0;pwnedghost" is not defined.');
            expect(captured.stderr().includes("\u001B")).toBe(false);
            expect(captured.stderr().includes("\u0007")).toBe(false);
        });
    });

    describe("handle — parse failures exit 2 (INVALID), before the command runs", () => {
        test("a value-expecting option without a value renders the issue + usage and exits 2", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["build", "--outdir"]);

            expect(exitCode).toBe(2);
            expect(captured.stderr()).toContain("expects a value");
            expect(captured.stdout()).toContain("Usage: voltis build");
        });

        test("an unknown flag on a known command renders the issue and exits 2", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["build", "--frobnicate"]);

            expect(exitCode).toBe(2);
            expect(captured.stderr()).toContain("--frobnicate");
        });

        test("an escape sequence inside a rejected argv token is defanged in the issue echo", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            // `build` declares no positional arguments, so the token is
            // rejected as unexpected — and its ESC introducer must not
            // reach the stream with it.
            const exitCode = await kernel.handle(["build", "\u001B[2Kextra"]);

            expect(exitCode).toBe(2);
            expect(captured.stderr()).toContain("Unexpected argument '[2Kextra'");
            expect(captured.stderr().includes("\u001B")).toBe(false);
        });
    });

    describe("call — programmatic invocation", () => {
        test("returns the exit code without printing through process streams", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const result = await kernel.call("frobnicate");

            expect(result.exitCode).toBe(1);
        });
    });

    describe("handle — dispatch failures before invocation resolve to exit codes, never rejections", () => {
        test("a command class that fails to load renders through the default handler and exits 1 — the promise resolves", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                commandManifest: createManifestWithUnloadableCommand(),
                serviceContainer: createBrokenClassLoadingContainer(),
            });

            const exitCode = await kernel.handle(["report:stats", "42"]);

            expect(exitCode).toBe(1);

            // The default handler's unexpected-error line — proof the
            // failure took the exception chain rather than escaping
            // handle() as a rejection.
            expect(captured.stderr()).toContain("Error: Cannot find module './PdfExporter'");
        });

        test("call() resolves { exitCode: 1 } for the same class-load failure instead of rejecting", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                commandManifest: createManifestWithUnloadableCommand(),
                serviceContainer: createBrokenClassLoadingContainer(),
            });

            const result = await kernel.call("report:stats", ["42"]);

            expect(result.exitCode).toBe(1);
        });
    });

    describe("handle — alias expansion happens before resolution", () => {
        beforeEach(() => {
            aliasTargetRunCount = 0;
        });

        test("an aliased invocation dispatches the expanded target command and exits 0", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: createFakeServiceContainer(),
                explicitCommands: [AliasTargetCommand],
                aliases: { sync: "alias:target" },
            });

            const exitCode = await kernel.handle(["sync"]);

            expect(exitCode).toBe(0);
            expect(aliasTargetRunCount).toBe(1);
        });

        test("prototype members are never treated as aliases — __proto__, constructor, and toString stay unknown commands", async () => {
            // The alias map is indexed with a raw argv token. Without a
            // null-prototype copy, these tokens resolve inherited object
            // members (Object.prototype, the Object function, a method)
            // and a non-string command name leaks into the pipeline.
            for (const prototypeMemberToken of ["__proto__", "constructor", "toString"])
            {
                const captured = CapturedConsoleStreams.create();
                const kernel = createKernelWith(captured.streams, {
                    aliases: { sync: "alias:target" },
                });

                const exitCode = await kernel.handle([prototypeMemberToken]);

                expect(exitCode).toBe(1);
                expect(captured.stderr()).toContain(`Command "${prototypeMemberToken}" is not defined.`);
                expect(captured.stderr()).not.toContain("[object");
            }
        });

        test("a bootless alias to a manifest command reports the EXPANDED name in the needs-application error", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                commandManifest: createManifestWithUnloadableCommand(),
                aliases: { stats: "report:stats" },
            });

            const exitCode = await kernel.handle(["stats"]);

            // The error names 'report:stats', not the alias the user
            // typed — proof the alias expanded before resolution ran.
            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("Command 'report:stats' needs a booted Voltis application");
        });

        test("an aliased invocation with --help renders help for the expanded target", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                commandManifest: createManifestWithUnloadableCommand(),
                aliases: { stats: "report:stats" },
            });

            const exitCode = await kernel.handle(["stats", "--help"]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("voltis report:stats");
        });

        test("an alias pointing at a name nothing defines reports the expanded name as unknown", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                aliases: { ghost: "missing:cmd" },
            });

            const exitCode = await kernel.handle(["ghost"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("Command \"missing:cmd\" is not defined.");
        });
    });

    describe("handle — per-command help renders from the manifest grammar without loading the class", () => {
        test("`<manifest command> --help` succeeds even though the entry's classKey is unloadable", async () => {
            const captured = CapturedConsoleStreams.create();

            // A container IS present, so dispatch would normally reach the
            // class loader — and this manifest entry's classKey points at
            // nothing. Exit 0 with rendered help therefore proves the help
            // path read the serialised grammar and never touched the class.
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: createFakeServiceContainer(),
                commandManifest: createManifestWithUnloadableCommand(),
            });

            const exitCode = await kernel.handle(["report:stats", "--help"]);

            expect(exitCode).toBe(0);
            expect(captured.stdout()).toContain("Send usage statistics to a team.");
            expect(captured.stdout()).toContain("voltis report:stats <user> [options]");
            expect(captured.stdout()).toContain("The user id [required]");
            expect(captured.stdout()).toContain("-t, --to=<value>");
            expect(captured.stdout()).toContain("[default: ops]");
        });

        test("--help on an unknown command still reports it is not defined and exits 1", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["frobnicate", "--help"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("\"frobnicate\" is not defined");
        });
    });

    describe("handle — application-tier commands on the bootless tier exit 1", () => {
        test("a framework Application-tier command (serve) fails with the pinned guidance message", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernel(captured.streams);

            const exitCode = await kernel.handle(["serve"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain(
                "Command 'serve' needs a booted Voltis application — run it from inside a Voltis project directory."
            );
        });

        test("a manifest command without a container fails the same way instead of attempting a class load", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                commandManifest: createManifestWithUnloadableCommand(),
            });

            const exitCode = await kernel.handle(["report:stats", "42"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("Command 'report:stats' needs a booted Voltis application");
        });
    });

    describe("constructor — explicit command registrations fail loud on name collisions", () => {
        test("an explicit command colliding with a framework command name throws DuplicateCommandNameError", () => {
            const captured = CapturedConsoleStreams.create();

            try
            {
                createKernelWith(captured.streams, { explicitCommands: [CollidingBuildCommand] });
                throw new Error("Expected DuplicateCommandNameError to be thrown");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DuplicateCommandNameError);
                const duplicateError = error as DuplicateCommandNameError;
                expect(duplicateError.commandName).toBe("build");
                expect(duplicateError.message).toContain("the Voltis framework");
            }
        });

        test("two explicit commands sharing one name throw DuplicateCommandNameError naming the shared name", () => {
            const captured = CapturedConsoleStreams.create();

            try
            {
                createKernelWith(captured.streams, {
                    explicitCommands: [FirstDuplicateCommand, SecondDuplicateCommand],
                });
                throw new Error("Expected DuplicateCommandNameError to be thrown");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DuplicateCommandNameError);
                const duplicateError = error as DuplicateCommandNameError;
                expect(duplicateError.commandName).toBe("dupe:name");
                expect(duplicateError.message).toContain("another explicit kernel registration");
            }
        });
    });

    describe("constructor — the queue's command names are the framework's", () =>
    {
        test("the framework's own command set holds each of them, so the collision check below has a name to find", () =>
        {
            const registry = FrameworkCommandRegistry.standard();

            expect(QUEUE_COMMAND_NAMES.filter((commandName) => registry.find(commandName) === null)).toEqual([]);
        });

        test.each([...QUEUE_COMMAND_NAMES])("a userland command named '%s' collides with the framework's, with DuplicateCommandNameError", (commandName) =>
        {
            const captured = CapturedConsoleStreams.create();
            const collision = FailureCapture.thrown(
                () => createKernelWith(captured.streams, { explicitCommands: [userlandCommandNamed(commandName)] }),
                DuplicateCommandNameError
            );

            expect(collision.commandName).toBe(commandName);
            expect(collision.message).toBe(
                `Command name '${commandName}' is declared more than once: by 'the Voltis framework' and 'an explicit ` +
                "kernel registration'. Every command name must be unique — rename one of them."
            );
        });
    });

    // Regression: only an explicit registration was checked, so a scanned
    // command named like one of the framework's lost to it silently, and
    // never ran.
    describe("constructor — a scanned command fails loud on a name the framework answers itself", () =>
    {
        test.each(["queue:work", "serve", "build", "list"])("a scanned command named '%s' collides with the framework's, naming its class and file", (commandName) =>
        {
            const captured = CapturedConsoleStreams.create();
            const collision = FailureCapture.thrown(
                () => createKernelWith(captured.streams, { commandManifest: manifestWithScannedCommandNamed(commandName) }),
                DuplicateCommandNameError
            );

            expect(collision.commandName).toBe(commandName);
            expect(collision.message).toBe(
                `Command name '${commandName}' is declared more than once: by 'the Voltis framework' and ` +
                "'ScannedCommand (modules/Ops/Interface/Commands/ScannedCommand.ts)'. Every command name must be unique " +
                "— rename one of them."
            );
        });

        test("a scanned command with a name of its own, even one in the framework's queue: namespace, builds the kernel", () =>
        {
            const captured = CapturedConsoleStreams.create();

            for (const commandName of ["report:stats", "queue:digest"])
            {
                expect(() => createKernelWith(captured.streams, { commandManifest: manifestWithScannedCommandNamed(commandName) })).not.toThrow();
            }
        });

        test("an explicit registration named 'list', which the kernel answers itself, collides as a framework command does", () =>
        {
            const captured = CapturedConsoleStreams.create();
            const collision = FailureCapture.thrown(
                () => createKernelWith(captured.streams, { explicitCommands: [userlandCommandNamed("list")] }),
                DuplicateCommandNameError
            );

            expect(collision.message).toContain("by 'the Voltis framework' and 'an explicit kernel registration'");
        });
    });

    describe("handle — exception chain order: per-command handler → userland mappings → framework default", () => {
        beforeEach(() => {
            perCommandRenderRunCount = 0;
            globalRenderRunCount = 0;
        });

        test("a per-command static handler claims the exit code before any userland kernel mapping runs", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: createFakeServiceContainer(),
                explicitCommands: [ChainExplodingOwnHandlerCommand],
                exceptionHandlers: [{ exceptions: [ChainProbeError], handler: GlobalRenderHandler }],
            });

            const exitCode = await kernel.handle(["chain:explode-own"]);

            expect(exitCode).toBe(21);
            expect(perCommandRenderRunCount).toBe(1);
            expect(globalRenderRunCount).toBe(0);
        });

        test("without a per-command handler, the userland kernel mapping claims the exit code before the default", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: createFakeServiceContainer(),
                explicitCommands: [ChainExplodingCommand],
                exceptionHandlers: [{ exceptions: [ChainProbeError], handler: GlobalRenderHandler }],
            });

            const exitCode = await kernel.handle(["chain:explode"]);

            expect(exitCode).toBe(22);
            expect(globalRenderRunCount).toBe(1);
            // The default handler never ran — its rendering of the
            // original error would have landed on stderr.
            expect(captured.stderr()).not.toContain("ChainProbeError:");
        });

        test("with no handler anywhere, the framework default renders the original error and exits 1", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: createFakeServiceContainer(),
                explicitCommands: [ChainExplodingCommand],
            });

            const exitCode = await kernel.handle(["chain:explode"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("ChainProbeError: kernel chain probe boom");
        });

        test("a crashing userland handler is contained — the crash is surfaced and the ORIGINAL error reaches the default", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: createFakeServiceContainer(),
                explicitCommands: [ChainExplodingCommand],
                exceptionHandlers: [{ exceptions: [ChainProbeError], handler: CrashingReportGlobalHandler }],
            });

            const exitCode = await kernel.handle(["chain:explode"]);

            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain(
                "Console exception handler crashed (handler exploded mid-report) — using the framework default."
            );
            // The handler's crash never replaced the original exception.
            expect(captured.stderr()).toContain("ChainProbeError: kernel chain probe boom");
        });

        test("a handler that crashes in render() after reporting keeps the single-log-entry rule — the floor renders without re-reporting", async () => {
            const capturingLogger = installCapturingLogger();

            try
            {
                const captured = CapturedConsoleStreams.create();
                const kernel = createKernelWith(captured.streams, {
                    serviceContainer: createFakeServiceContainer(),
                    application: createFakeApplication(),
                    explicitCommands: [ChainExplodingCommand],
                    exceptionHandlers: [{ exceptions: [ChainProbeError], handler: CrashingRenderGlobalHandler }],
                });

                const exitCode = await kernel.handle(["chain:explode"]);
                await flushTestLogger();

                expect(exitCode).toBe(1);
                expect(captured.stderr()).toContain(
                    "Console exception handler crashed (handler exploded mid-render) — using the framework default."
                );
                expect(captured.stderr()).toContain("ChainProbeError: kernel chain probe boom");

                const loggedMessages = capturingLogger.transport.records().map((record) => record.message);

                // The handler's report wrote the original's entry exactly once…
                expect(loggedMessages.filter((message) => message === "recorded by the global handler")).toHaveLength(1);

                // …the floor did not write a second entry for the original…
                expect(loggedMessages.filter((message) => message === "kernel chain probe boom")).toHaveLength(0);

                // …and the crash itself reached the log pipeline.
                expect(
                    loggedMessages.filter((message) => message.startsWith("Console exception handler crashed"))
                ).toHaveLength(1);
            }
            finally
            {
                capturingLogger.restore();
            }
        });

        test("a crash inside report() forfeits the original's log entry — the crash entry is the signal, never a double report", async () => {
            const capturingLogger = installCapturingLogger();

            try
            {
                const captured = CapturedConsoleStreams.create();
                const kernel = createKernelWith(captured.streams, {
                    serviceContainer: createFakeServiceContainer(),
                    application: createFakeApplication(),
                    explicitCommands: [ChainExplodingCommand],
                    exceptionHandlers: [{ exceptions: [ChainProbeError], handler: CrashingReportGlobalHandler }],
                });

                const exitCode = await kernel.handle(["chain:explode"]);
                await flushTestLogger();

                expect(exitCode).toBe(1);

                const loggedMessages = capturingLogger.transport.records().map((record) => record.message);

                expect(
                    loggedMessages.filter((message) => message.startsWith("Console exception handler crashed"))
                ).toHaveLength(1);
                expect(loggedMessages.filter((message) => message === "kernel chain probe boom")).toHaveLength(0);

                // stderr still carries the original for the operator.
                expect(captured.stderr()).toContain("ChainProbeError: kernel chain probe boom");
            }
            finally
            {
                capturingLogger.restore();
            }
        });

        test("an AlreadyReportedError from the per-command layer is unwrapped — the default renders the ORIGINAL error", async () => {
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: createFakeServiceContainer(),
                explicitCommands: [ChainReportingOnlyCommand],
            });

            const exitCode = await kernel.handle(["chain:reporting-only"]);

            // A reporting-only per-command handler reports, renders null,
            // and escalates the original wrapped in AlreadyReportedError.
            // The kernel must unwrap it: the default renders the original
            // error's name and message, never the opaque marker object.
            expect(exitCode).toBe(1);
            expect(captured.stderr()).toContain("ChainProbeError: reporting-only probe boom");
            expect(captured.stderr()).not.toContain("[object");
        });
    });
});

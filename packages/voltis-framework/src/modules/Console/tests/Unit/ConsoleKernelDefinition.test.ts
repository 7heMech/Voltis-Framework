import { describe, expect, test } from "bun:test";

import { Command } from "@voltis/modules/Console/Command";
import { ConsoleKernelDefinition } from "@voltis/modules/Console/ConsoleKernelDefinition";
import { ConsoleExceptionHandler } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import type { ConsoleExceptionHandlerMapping } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";
import type { Application } from "@voltis/modules/System/Application";

class StubCommand extends Command
{
    public static readonly signature = defineSignature("stub:run");

    public async handle(): Promise<number>
    {
        return Command.SUCCESS;
    }
}

class StubConsoleExceptionHandler extends ConsoleExceptionHandler
{
}

/**
 * A recording stand-in for the four Application fluent methods the
 * definition's framework-owned register() wires declared fields into.
 */
type RecordedRegistrations = {
    commands: CommandClass[];
    exceptionHandlers: ConsoleExceptionHandlerMapping[];
    aliases: Record<string, string>;
    discoveryDisabled: boolean;
};

function createRecordingApplication(): { application: Application; recorded: RecordedRegistrations }
{
    const recorded: RecordedRegistrations = {
        commands: [],
        exceptionHandlers: [],
        aliases: {},
        discoveryDisabled: false,
    };

    const application = {
        consoleCommands: function (...commandClasses: CommandClass[]): unknown
        {
            recorded.commands.push(...commandClasses);
            return this;
        },
        consoleExceptionHandlers: function (...mappings: ConsoleExceptionHandlerMapping[]): unknown
        {
            recorded.exceptionHandlers.push(...mappings);
            return this;
        },
        consoleCommandAliases: function (aliases: Readonly<Record<string, string>>): unknown
        {
            recorded.aliases = { ...recorded.aliases, ...aliases };
            return this;
        },
        disableConsoleCommandDiscovery: function (): unknown
        {
            recorded.discoveryDisabled = true;
            return this;
        },
    } as unknown as Application;

    return { application: application, recorded: recorded };
}

describe("ConsoleKernelDefinition", () => {
    describe("inheritance", () => {
        test("a concrete subclass is an instance of ConsoleKernelDefinition and the channel-agnostic KernelDefinition", () => {
            class EmptyConsoleKernel extends ConsoleKernelDefinition
            {
            }

            const kernel = new EmptyConsoleKernel();

            expect(kernel).toBeInstanceOf(ConsoleKernelDefinition);
            expect(kernel).toBeInstanceOf(KernelDefinition);
        });
    });

    describe("register() — declared-fields wiring", () => {
        test("an all-defaults subclass makes NO application calls — empty declarations wire nothing", () => {
            class EmptyConsoleKernel extends ConsoleKernelDefinition
            {
            }

            const { application, recorded } = createRecordingApplication();

            new EmptyConsoleKernel().register(application);

            expect(recorded.commands).toHaveLength(0);
            expect(recorded.exceptionHandlers).toHaveLength(0);
            expect(recorded.aliases).toEqual({});
            expect(recorded.discoveryDisabled).toBe(false);
        });

        test("declared commands, exception handlers, and aliases each reach their fluent method", () => {
            const handlerMapping: ConsoleExceptionHandlerMapping = {
                exceptions: [RangeError],
                handler: StubConsoleExceptionHandler,
            };

            class DeclaringConsoleKernel extends ConsoleKernelDefinition
            {
                protected override readonly commands: readonly CommandClass[] = [StubCommand];
                protected override readonly exceptionHandlers: readonly ConsoleExceptionHandlerMapping[] = [
                    handlerMapping,
                ];
                protected override readonly aliases: Readonly<Record<string, string>> = { run: "stub:run" };
            }

            const { application, recorded } = createRecordingApplication();

            new DeclaringConsoleKernel().register(application);

            expect(recorded.commands).toEqual([StubCommand]);
            expect(recorded.exceptionHandlers).toEqual([handlerMapping]);
            expect(recorded.aliases).toEqual({ run: "stub:run" });
            expect(recorded.discoveryDisabled).toBe(false);
        });

        test("discoverCommands=false disables discovery without touching the other fluent methods", () => {
            class NoDiscoveryConsoleKernel extends ConsoleKernelDefinition
            {
                protected override readonly discoverCommands: boolean = false;
            }

            const { application, recorded } = createRecordingApplication();

            new NoDiscoveryConsoleKernel().register(application);

            expect(recorded.discoveryDisabled).toBe(true);
            expect(recorded.commands).toHaveLength(0);
        });
    });

    describe("boot() — inherited default", () => {
        test("default boot() resolves cleanly when not overridden", async () => {
            class EmptyConsoleKernel extends ConsoleKernelDefinition
            {
            }

            const kernel = new EmptyConsoleKernel();

            await kernel.boot();

            expect(kernel).toBeInstanceOf(ConsoleKernelDefinition);
        });
    });
});

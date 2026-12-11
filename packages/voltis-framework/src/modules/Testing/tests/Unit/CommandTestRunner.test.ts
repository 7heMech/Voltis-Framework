import { describe, expect, test } from "bun:test";

import { Command } from "#voltis/modules/Console/Command";
import type { CommandContext } from "#voltis/modules/Console/CommandContext";
import type { Input } from "#voltis/modules/Console/Input/Input";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "#voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { ScriptedConsoleIo } from "#voltis/modules/Testing/Internal/Console/ScriptedConsoleIo";

/**
 * `CommandTestRunner` runs a command as the console invoker does, so a
 * command test sees what a real run sees: its parsed values, its context
 * and console bound before `handle()`, the exit code it returns, and the
 * failure its `this.fail()` raises, while any other error still escapes.
 */

class GreetCommand extends Command
{
    public static override readonly displayName: string = "GreetCommand";

    public static readonly signature = defineSignature("greet")
        .option("name", { description: "Who to greet" })
        .flag("refuse", { description: "Fail instead" })
        .flag("explode", { description: "Throw an ordinary error" });

    public static readonly description = "Greets someone.";

    public seenContext: CommandContext | null = null;

    public async handle(input: Input<typeof GreetCommand.signature>): Promise<number>
    {
        this.seenContext = this.context;

        if (input.option("explode"))
        {
            throw new Error("Something unrelated broke.");
        }

        if (input.option("refuse"))
        {
            this.fail("Refusing to greet.", Command.INVALID);
        }

        this.io.line(`Hello, ${input.option("name") ?? "nobody"}.`);

        return 0;
    }
}

/** Runs `GreetCommand` with `values`, over a scripted console writing to `captured`. */
async function runGreet(values: Record<string, string | boolean>, captured: CapturedConsoleStreams = CapturedConsoleStreams.create()): Promise<{
    readonly command: GreetCommand;
    readonly outcome: Awaited<ReturnType<typeof CommandTestRunner.run>>;
}>
{
    const command = new GreetCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "greet",
        signature: GreetCommand.signature,
        values: { refuse: false, explode: false, ...values },
        application: null,
        io: new ScriptedConsoleIo(captured, []),
        handle: async (input) => await command.handle(input),
    });

    return { command: command, outcome: outcome };
}

describe("CommandTestRunner", () =>
{
    test("it binds the context and console before handle() runs, and hands back the exit code", async () =>
    {
        const captured = CapturedConsoleStreams.create();
        const { command, outcome } = await runGreet({ name: "Ada" }, captured);

        expect(outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(command.seenContext?.commandName).toBe("greet");
        expect(captured.stdout()).toContain("Hello, Ada.");
    });

    test("a failure raised with this.fail() is handed back with its exit code", async () =>
    {
        const { outcome } = await runGreet({ refuse: true });

        expect(outcome.outcome).toBe("failed");
        expect(outcome.outcome === "failed" ? [outcome.failure.exitCode, outcome.failure.message] : null).toEqual([Command.INVALID, "Refusing to greet."]);
    });

    test("the context's base path is the root given, and / when none is", async () =>
    {
        const { command } = await runGreet({ name: "Ada" });
        const rooted = new GreetCommand();

        await CommandTestRunner.run({
            command: rooted,
            commandName: "greet",
            signature: GreetCommand.signature,
            values: { refuse: false, explode: false },
            application: null,
            basePath: "/srv/shop",
            io: new ScriptedConsoleIo(CapturedConsoleStreams.create(), []),
            handle: async (input) => await rooted.handle(input),
        });

        expect([command.seenContext?.basePath, rooted.seenContext?.basePath]).toEqual(["/", "/srv/shop"]);
    });

    test("any other error escapes, as it would reach the exception handlers", async () =>
    {
        const failure = await FailureCapture.rejection(async () => await runGreet({ explode: true }));

        expect((failure as Error).message).toBe("Something unrelated broke.");
    });
});

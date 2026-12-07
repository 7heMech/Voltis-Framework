// Composed over `minimal-app` as `modules/LateConfigure/Interface/Commands/LateConfigureCommand.ts`.
import { Command } from "@voltis/modules/Console/Command";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ConfigureAttempt } from "../../Application/Services/ConfigureAttempt";

/**
 * A command that calls `Auth.configure()` in its `handle()`, as a
 * command run once the app has booted would, and prints how the call
 * ended as one line of JSON.
 */
export class LateConfigureCommand extends Command
{
    public static readonly signature = defineSignature("late-configure:call");

    public static readonly description = "Call Auth.configure() from a command, and print how the call ended.";

    public async handle(): Promise<number>
    {
        this.io.line(JSON.stringify(ConfigureAttempt.make()));

        return Command.SUCCESS;
    }
}

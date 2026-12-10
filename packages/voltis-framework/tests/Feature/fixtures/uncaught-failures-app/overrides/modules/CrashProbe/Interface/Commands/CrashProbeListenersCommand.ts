// Composed over `minimal-app` as `modules/CrashProbe/Interface/Commands/CrashProbeListenersCommand.ts`.
import { Command, defineSignature } from "@voltis/modules/Console/main";

/**
 * A one-shot command that prints how many listeners the process holds for
 * the two uncaught-failure events while it runs. A one-shot command binds
 * none, so the runtime's own handling of an uncaught failure applies to it.
 */
export class CrashProbeListenersCommand extends Command
{
    public static readonly signature = defineSignature("crash-probe:listeners");

    public static readonly description = "Print the uncaught-failure listeners the process holds.";

    public handle(): number
    {
        process.stdout.write(
            `FIXTURE_FAILURE_LISTENERS:uncaughtException=${process.listenerCount("uncaughtException")};` +
            `unhandledRejection=${process.listenerCount("unhandledRejection")}\n`
        );

        return Command.SUCCESS;
    }
}

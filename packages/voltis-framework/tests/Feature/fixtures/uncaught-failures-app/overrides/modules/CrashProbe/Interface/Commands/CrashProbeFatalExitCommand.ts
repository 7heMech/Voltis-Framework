// Composed over `minimal-app` as `modules/CrashProbe/Interface/Commands/CrashProbeFatalExitCommand.ts`.
import { config } from "@voltis/modules/Config/Helpers/config";
import { Command, defineSignature } from "@voltis/modules/Console/main";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { HandedLaterFileTransport } from "../../Infrastructure/Logging/HandedLaterFileTransport";

/**
 * A one-shot command that logs a fatal record of its own with
 * `exit: true`, in an app whose only transport cannot write a record
 * immediately, as an app that reports only to an error tracker has.
 *
 * It leaves the logger with the handed-later transport alone, over the
 * file the spawning test names in `CRASH_PROBE_HANDED_LATER_LOG`, then
 * calls `fatal()`. The process ends inside that call with exit code 7, so
 * the transport is never handed the record, and stderr is the only place
 * the record can be.
 */
export class CrashProbeFatalExitCommand extends Command
{
    public static readonly signature = defineSignature("crash-probe:fatal-exit");

    public static readonly description = "Log a fatal record with exit: true through a transport that cannot write immediately.";

    public handle(): number
    {
        const handedLaterLogPath = config.getOrFail<string>("env.CRASH_PROBE_HANDED_LATER_LOG");

        log().setTransports([new HandedLaterFileTransport(handedLaterLogPath)]);

        log().channel("CrashProbe").fatal(
            "crash probe: the ledger is out of balance",
            { error: new RangeError("crash probe: the totals differ") },
            { exit: true, exitCode: 7 }
        );

        return Command.SUCCESS;
    }
}

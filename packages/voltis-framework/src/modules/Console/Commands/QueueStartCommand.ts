import type { Input } from "@voltis/modules/Console/Input/Input";
import { GlobalFlagExtractor } from "@voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { QueueLaunchCommand } from "@voltis/modules/Console/QueueControl/QueueLaunchCommand";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { LoggerBootstrapper } from "@voltis/modules/Logging/Bootstrap/LoggerBootstrapper";
import { hasGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { QueueSupervisor } from "@voltis/modules/Queue/Supervisor/QueueSupervisor";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";

/**
 * Implements `voltis queue:start`: spawn the queue supervisor as a
 * detached background process, wait until every worker it starts is
 * taking jobs, and return the terminal. The supervisor keeps the workers
 * running, replacing one that recycles and restarting one that crashes,
 * until `queue:stop`.
 *
 * Bootless tier: starting needs neither the config nor the env, and each
 * worker boots the app itself. All or nothing: exit 0 means every worker
 * is taking jobs; a worker that cannot start is printed loud in THIS
 * terminal, with the captured output, and leaves nothing running.
 *
 * `--supervise` runs the supervisor itself, in the process `queue:start`
 * spawned, as `serve --detached` runs the detached server. It is spawned
 * from the app's entry (`main.ts` or the compiled bundle), whose
 * `runFromCommandLine()` dispatches it without booting the app.
 */
export class QueueStartCommand extends QueueLaunchCommand
{
    public static override readonly displayName: string = "QueueStartCommand";

    public static readonly signature = defineSignature("queue:start")
        .option("workers", { description: "How many queue workers to keep running (default: 1)" })
        .option("connection", {
            description: "The queue connection the workers take jobs from, from config/queue.ts (default: the default connection)",
        })
        .option("queue", {
            description: "The queues the workers take jobs from, as a comma list in priority order (default: every queue)",
        })
        .option("max-jobs", { description: "Recycle each worker once it has taken this many jobs" })
        .option("max-seconds", { description: "Recycle each worker once it has run this many seconds, after its running job" })
        .option("entry", { description: "Entry file to run, relative to the app root (default: main.ts)." })
        .flag("dist", { description: "Run the compiled bundle at dist/main.compiled.js instead of main.ts." })
        .flag("supervise", { description: "Run as the detached supervisor 'queue:start' starts — internal." });

    public static readonly description = "Start queue workers in the background, under a supervisor that restarts them.";

    // The supervisor runs for as long as its process does, and holds no
    // state a request scope would own.
    public static override readonly runsInRequestScope: boolean = false;

    /**
     * Whether argv runs the supervisor, read from the raw argv as
     * `ConsoleBootLoggingPolicy` reads it: `runFromCommandLine()` asks
     * before anything boots. Tokens after a `--` separator are positional
     * values, never flags, so the scan stops there.
     */
    public static isSupervisorInvocation(argumentVector: readonly string[]): boolean
    {
        const extraction = new GlobalFlagExtractor().extract(argumentVector);

        if (extraction.remainingArgv[0] !== QueueStartCommand.signature.commandName)
        {
            return false;
        }

        for (const argumentToken of extraction.remainingArgv.slice(1))
        {
            if (argumentToken === "--")
            {
                return false;
            }

            if (argumentToken === "--supervise")
            {
                return true;
            }
        }

        return false;
    }

    public async handle(input: Input<typeof QueueStartCommand.signature>): Promise<number>
    {
        const startOptions = this.readStartOptions({
            workers: input.option("workers"),
            connection: input.option("connection"),
            queue: input.option("queue"),
            maxJobs: input.option("max-jobs"),
            maxSeconds: input.option("max-seconds"),
        }, null);

        if (input.option("supervise"))
        {
            return await this.runSupervisor(startOptions);
        }

        await this.assertVoltisAppRoot();

        const distRequested = input.option("dist");
        const entry = this.resolveEntry(input.option("entry") ?? null, distRequested);

        return await this.launchWorkers(entry, startOptions, distRequested);
    }

    /**
     * The supervisor logs through the console logger the entry's
     * `Application` constructor bound, into the capture log its stdout is.
     * One started through the `voltis` binary has no `Application`, so it
     * binds the same default logger first. Nothing boots, so no shutdown
     * flushes the logger before the entry exits: the supervisor flushes it
     * itself, or its last lines would be lost.
     */
    private async runSupervisor(startOptions: QueueStartOptions): Promise<number>
    {
        if (hasGlobalLogger() === false)
        {
            new LoggerBootstrapper().bootDefault();
        }

        try
        {
            return await new QueueSupervisor({
                basePath: this.context.basePath,
                entryPath: Bun.main,
                startOptions: startOptions,
            }).run();
        }
        finally
        {
            await log().flush();
        }
    }
}

import { Command } from "@voltis/modules/Console/Command";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";

/**
 * Implements `voltis queue:work`: one queue worker in the foreground, taking
 * jobs one at a time until it is stopped or recycles. Whatever runs it
 * restarts it: Docker, systemd, or the supervisor `queue:start` runs.
 *
 * The first SIGTERM or SIGINT drains: the worker takes no more jobs and lets
 * the running one finish, for up to `worker.drainTimeout`. A deliberate
 * second press stops the running job at once. `handle()` then returns, and
 * the command line's normal shutdown follows, so a press during it forces
 * the exit.
 *
 * However the worker stops, recycles included, the command exits with code
 * 0, so a supervisor starts a fresh worker with no crash backoff. A worker
 * that cannot start, on a sync connection, without its tables or without its
 * lease thread, fails instead.
 */
export class QueueWorkCommand extends Command
{
    public static override readonly displayName: string = "QueueWorkCommand";

    public static readonly signature = defineSignature("queue:work")
        .option("connection", {
            description: "The queue connection to work, from config/queue.ts (default: the default connection)",
        })
        .option("queue", {
            description: "The queues to take jobs from, as a comma list in priority order (default: every queue)",
        })
        .option("max-jobs", {
            description: "Exit after taking this many jobs, for whatever runs the worker to start a fresh one",
        })
        .option("max-seconds", {
            description: "Exit after running this many seconds, once the running job has finished",
        })
        .flag("detached", {
            description: "Run as a worker 'queue:start' started — terminal output is suppressed.",
        });

    public static readonly description = "Run a queue worker in the foreground, until it is stopped.";

    // The worker runs for as long as the process does. Each job's attempt
    // opens a scope of its own, and a command-level scope here would stay
    // open, its store undisposed, for the whole run.
    public static override readonly runsInRequestScope: boolean = false;

    public async handle(input: Input<typeof QueueWorkCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail("queue:work needs a booted Voltis application — run it from inside a Voltis project directory.");
        }

        const queues = await application.container.resolve(QueueManager);
        const connectionName = input.option("connection") ?? queues.defaultConnection().connectionName;
        const maxSeconds = this.parsePositiveWholeNumber("max-seconds", input.option("max-seconds"));
        const worker = await queues.createWorker({
            connectionName: connectionName,
            selection: this.parseQueueSelection(input.option("queue")),
            maxJobs: this.parsePositiveWholeNumber("max-jobs", input.option("max-jobs")),
            maxRuntimeMs: maxSeconds === null ? null : this.boundedRuntimeMs(maxSeconds),
        });

        application.onTerminationSignal((press) =>
        {
            if (press.isRepeat)
            {
                worker.stopNow();
            }
            else
            {
                worker.stop();
            }
        });

        // Jobs run from here on, so every global slot's write surface is
        // sealed, as it is once the HTTP server accepts requests: a bind or
        // reset now would swap a service under a running job. The shutdown
        // that follows this command reopens it.
        GlobalServiceSlot.sealBinds();

        const ending = await worker.run();

        log().channel("Queue").info("The queue worker stopped.", {
            connection: connectionName,
            reason: ending.reason,
        });

        return ExitCode.Success;
    }

    /**
     * Every queue, oldest job first, when no list is given; otherwise the
     * named queues, in the order given, each a valid queue name and named
     * once.
     */
    private parseQueueSelection(rawQueues: string | undefined): QueueSelection
    {
        if (rawQueues === undefined)
        {
            return { kind: "every-queue" };
        }

        const queueNames = rawQueues.split(",").map((queueName) => queueName.trim());

        for (const queueName of queueNames)
        {
            if (QueueValueDomain.QUEUE_NAME.accepts(queueName) === false)
            {
                this.fail(
                    `--queue takes queue names separated by commas, and '${this.io.sanitise(queueName)}' ` +
                    `${QueueValueDomain.QUEUE_NAME.requirement}`,
                    Command.INVALID
                );
            }
        }

        if (new Set(queueNames).size !== queueNames.length)
        {
            this.fail(
                `--queue names a queue more than once: '${this.io.sanitise(rawQueues)}'.`,
                Command.INVALID
            );
        }

        return { kind: "named", queues: queueNames };
    }

    /**
     * `null` when the option is absent; otherwise digits only, from 1 to
     * the largest safe integer.
     */
    private parsePositiveWholeNumber(optionName: string, rawValue: string | undefined): number | null
    {
        if (rawValue === undefined)
        {
            return null;
        }

        const parsedValue = /^[1-9]\d*$/u.test(rawValue) ? Number(rawValue) : Number.NaN;

        if (Number.isSafeInteger(parsedValue) === false)
        {
            this.fail(
                `--${optionName} must be a whole number of at least 1, got '${this.io.sanitise(rawValue)}'.`,
                Command.INVALID
            );
        }

        return parsedValue;
    }

    /** Bounded at what a timer can arm, as every time a worker counts down to is. */
    private boundedRuntimeMs(maxSeconds: number): number
    {
        const maxRuntimeMs = maxSeconds * 1000;

        if (maxRuntimeMs > QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS)
        {
            this.fail(
                `--max-seconds can be at most ${Math.floor(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS / 1000)} ` +
                `(about 24 days), the longest a timer can arm, got ${maxSeconds}.`,
                Command.INVALID
            );
        }

        return maxRuntimeMs;
    }
}

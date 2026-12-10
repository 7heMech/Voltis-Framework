import { Command } from "@voltis/modules/Console/Command";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { QueueWorkerOptionParser } from "@voltis/modules/Console/QueueControl/QueueWorkerOptionParser";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { WorkerReporter } from "@voltis/modules/Queue/Supervisor/WorkerReporter";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import { TerminationCause } from "@voltis/modules/System/Enums/TerminationCause";

/**
 * Implements `voltis queue:work`: one queue worker in the foreground, taking
 * jobs one at a time until it is stopped or recycles. Whatever runs it
 * restarts it: Docker, systemd, or the supervisor `queue:start` runs.
 *
 * `--queue` narrows the queues it takes jobs from. It always takes the
 * jobs on the framework's own queue too, and queues the scheduled jobs of
 * its connection as they come due, whatever `--queue` says. A queued mail
 * is on a queue of the application's, so a worker sends it only when it
 * serves that queue.
 *
 * The first SIGTERM or SIGINT drains: the worker takes no more jobs and lets
 * the running one finish, for up to `worker.drainTimeout`. A deliberate
 * second press stops the running job at once. `handle()` then returns, and
 * the command line's normal shutdown follows, so a press during it forces
 * the exit.
 *
 * A fatal failure in the process (an uncaught exception, or an unhandled
 * rejection when `app.unhandledRejections` is `'exit'`) drains too, and a
 * job that drain has to stop keeps its attempt.
 *
 * Under the supervisor (`--detached`, with an IPC channel back to it), the
 * worker reports when it is taking jobs, and how long its stop may take,
 * and stops itself if the supervisor goes.
 *
 * A worker that stops on a signal, or recycles, exits with code 0, so a
 * supervisor starts a fresh worker with no crash backoff. One that a fatal
 * failure stopped exits with code 1, which a supervisor takes as a crash.
 * A worker that cannot start, on a sync connection, without its tables or
 * without its lease thread, fails too.
 *
 * `--check` boots the app and checks the worker could start, on its
 * connection and with its tables and lease thread, then exits without
 * taking a job: 0 when it could, 1 naming what would stop it. A database
 * that cannot be reached fails the check at once, where a worker would
 * wait for it. `queue:restart` runs it before it stops the running workers.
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
            description: "Exit after taking this many jobs from its queues, for whatever runs the worker to start a fresh one (the framework's own jobs are not counted)",
        })
        .option("max-seconds", {
            description: "Exit after running this many seconds, once the running job has finished",
        })
        .flag("detached", {
            description: "Run as a worker 'queue:start' started — terminal output is suppressed.",
        })
        .flag("check", {
            description: "Check the worker could start, then exit without taking a job.",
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

        const options = new QueueWorkerOptionParser(
            (message) => this.fail(message, Command.INVALID),
            (text) => this.io.sanitise(text)
        );
        const queues = await application.container.resolve(QueueManager);
        const connectionName = options.connectionName(input.option("connection")) ?? queues.defaultConnection().connectionName;
        const maxSeconds = options.maxSeconds(input.option("max-seconds"));
        const worker = await queues.createWorker({
            connectionName: connectionName,
            selection: options.queueSelection(input.option("queue")),
            maxJobs: options.positiveWholeNumber("max-jobs", input.option("max-jobs")),
            maxRuntimeMs: maxSeconds === null ? null : maxSeconds * 1000,
            shutdownTimeoutMs: application.shutdownTimeoutMs,
        });

        if (input.option("check"))
        {
            await worker.check();
            this.io.success(
                `A queue worker can start on the '${this.io.sanitise(connectionName)}' connection: its tables are ` +
                "ready and its lease thread reached the database."
            );

            return ExitCode.Success;
        }

        application.onTerminationRequest((request) =>
        {
            if (request.cause === TerminationCause.FatalFailure)
            {
                worker.stopAfterFatalFailure();
            }
            else if (request.isRepeat)
            {
                worker.stopNow();
            }
            else
            {
                worker.stop();
            }
        });

        const reporter = WorkerReporter.forCurrentProcess();

        reporter.onSupervisorGone(() =>
        {
            log().channel("Queue").warn(
                "The queue worker's supervisor has gone: its channel to the supervisor closed, so no one is left to " +
                "restart the worker or stop it, and the worker stops.",
                { worker: worker.id, connection: connectionName }
            );
            worker.stop();
        });
        const stopBudgetMs = WorkerStopBudget.of(worker.drainTimeoutMs, application.shutdownTimeoutMs);

        // Jobs run from here on, so every global slot's write surface is
        // sealed, as it is once the HTTP server accepts requests: a bind or
        // reset now would swap a service under a running job. The shutdown
        // that follows this command reopens it.
        GlobalServiceSlot.sealBinds();

        try
        {
            // The worker logs why it stopped, with its id and what it did.
            await worker.run({
                onTakingJobs: () => reporter.reportReady(stopBudgetMs),
            });
        }
        finally
        {
            reporter.stopListening();
        }

        return ExitCode.Success;
    }
}

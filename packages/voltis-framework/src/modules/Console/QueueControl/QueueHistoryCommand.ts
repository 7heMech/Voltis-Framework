import { Command } from "#voltis/modules/Console/Command";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import type { DatabaseJobHistory } from "#voltis/modules/Queue/History/DatabaseJobHistory";
import { QualifiedJobName } from "#voltis/modules/Queue/History/QualifiedJobName";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";

/**
 * The shared base of the commands that read and change a database queue
 * connection's job history: `queue:failed`, `queue:retry` and `queue:stats`.
 *
 * Each checks the connection's tables before it reads, as `queue:work`
 * does, so a missing or mismatched table fails naming `queue:install-tables`
 * or the setting to change, rather than with the server's own error.
 */
export abstract class QueueHistoryCommand extends Command
{
    public static override readonly displayName: string = "QueueHistoryCommand";

    // A one-shot read of the tables, with no unit of work to keep.
    public static override readonly runsInRequestScope: boolean = false;

    private static readonly MS_PER_SECOND: number = 1000;
    private static readonly SECONDS_PER_MINUTE: number = 60;
    private static readonly SECONDS_PER_HOUR: number = 60 * 60;
    private static readonly SECONDS_PER_DAY: number = 24 * 60 * 60;

    /**
     * The connection named by `--connection`, or the default, with its tables
     * checked and its history open.
     */
    protected async openHistory(
        commandName: string,
        connectionOption: string | undefined
    ): Promise<{
        readonly connectionName: string;
        readonly history: DatabaseJobHistory;
        readonly queues: QueueManager;
    }>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail(`${commandName} needs a booted Voltis application — run it from inside a Voltis project directory.`);
        }

        const queues = await application.container.resolve(QueueManager);
        const connectionName = connectionOption ?? queues.defaultConnection().connectionName;
        const driver = await queues.workableDriverFor(connectionName);

        await driver.requireReady();

        return { connectionName: connectionName, history: await queues.jobHistoryFor(connectionName), queues: queues };
    }

    /**
     * A job's name for a table, from the key its row holds, sanitised: its
     * module and its class name, as `queue:retry --job` takes it, or its
     * class name alone when the key gives no such name. One of the
     * framework's own jobs is marked as such, so it is not taken for one of
     * the application's.
     */
    protected describeJob(jobKey: string, kind: string): string
    {
        const jobName = this.io.sanitise(QualifiedJobName.ofClassKey(jobKey) ?? JobProtocol.jobNameOf(jobKey));

        return kind === "framework" ? `${jobName} (framework)` : jobName;
    }

    /** A span of time as a person reads it: `850ms`, `42s`, `3m 12s`, `5h 4m`, `2d 3h`. */
    protected describeSpan(durationMs: number): string
    {
        // Rounded to a whole millisecond before the unit is chosen, so a
        // span just under a second that rounds up to one is shown as `1s`,
        // never as `1000ms`.
        const wholeMs = Math.max(0, Math.round(durationMs));

        if (wholeMs < QueueHistoryCommand.MS_PER_SECOND)
        {
            return `${wholeMs}ms`;
        }

        const totalSeconds = Math.floor(wholeMs / QueueHistoryCommand.MS_PER_SECOND);

        if (totalSeconds < QueueHistoryCommand.SECONDS_PER_MINUTE)
        {
            return `${totalSeconds}s`;
        }

        if (totalSeconds < QueueHistoryCommand.SECONDS_PER_HOUR)
        {
            return `${Math.floor(totalSeconds / QueueHistoryCommand.SECONDS_PER_MINUTE)}m ` +
                `${totalSeconds % QueueHistoryCommand.SECONDS_PER_MINUTE}s`;
        }

        if (totalSeconds < QueueHistoryCommand.SECONDS_PER_DAY)
        {
            return `${Math.floor(totalSeconds / QueueHistoryCommand.SECONDS_PER_HOUR)}h ` +
                `${Math.floor((totalSeconds % QueueHistoryCommand.SECONDS_PER_HOUR) / QueueHistoryCommand.SECONDS_PER_MINUTE)}m`;
        }

        return `${Math.floor(totalSeconds / QueueHistoryCommand.SECONDS_PER_DAY)}d ` +
            `${Math.floor((totalSeconds % QueueHistoryCommand.SECONDS_PER_DAY) / QueueHistoryCommand.SECONDS_PER_HOUR)}h`;
    }
}

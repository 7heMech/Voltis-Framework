import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";
import { QueueNameCharacterEscaper } from "#voltis/modules/Queue/Internal/QueueNameCharacterEscaper";

/**
 * Thrown when a job names a queue connection `queue.connections` does not
 * declare. The message lists the configured names, so a typo is visible at
 * the failure site.
 *
 * The name can come from the command line (`--connection`), so the message
 * writes every character a queue name cannot hold as an escape
 * (`\u{000A}`), as the `--queue` refusal does: a line break in it cannot
 * start a new line where the console renders the error, and a stray space
 * or an invisible character in a mistyped name is shown. `connectionName`
 * keeps the name as it was given.
 */
export class UnknownQueueConnectionError extends QueueError
{
    public static override readonly displayName: string = "UnknownQueueConnectionError";

    public override readonly code = "queue-unknown-connection" as const;

    public readonly connectionName: string;

    public readonly configuredConnectionNames: readonly string[];

    public constructor(connectionName: string, configuredConnectionNames: readonly string[], options?: { cause?: unknown })
    {
        super(
            `No queue connection named '${QueueNameCharacterEscaper.escape(connectionName)}' is configured. ` +
            `Configured connections: ${configuredConnectionNames.join(", ")}.`,
            options
        );
        this.name = "UnknownQueueConnectionError";
        this.connectionName = connectionName;
        this.configuredConnectionNames = configuredConnectionNames;
    }
}

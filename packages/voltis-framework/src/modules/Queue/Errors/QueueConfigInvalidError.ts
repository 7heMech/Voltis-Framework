import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown at boot when a `queue.*` value is present but wrong: an unknown
 * driver, a `default` naming no connection, a table name that is not an
 * identifier, a duration outside its domain. The sibling of
 * `QueueConfigMissingError`, which covers absence.
 */
export class QueueConfigInvalidError extends QueueError
{
    public static override readonly displayName: string = "QueueConfigInvalidError";

    public override readonly code = "queue-config-invalid" as const;

    public readonly configKeyPath: string;

    public constructor(configKeyPath: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Queue config value '${configKeyPath}' is invalid: ${problemDescription} ` +
            "Fix it in your app's 'config/queue.ts' and reboot.",
            options
        );
        this.name = "QueueConfigInvalidError";
        this.configKeyPath = configKeyPath;
    }
}

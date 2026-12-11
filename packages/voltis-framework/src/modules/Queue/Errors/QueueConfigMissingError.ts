import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown by `QueueFrameworkModule.register` when a required `queue.*` config
 * key is absent at boot. Every app ships `config/queue.ts`, so a missing key
 * means a missing file, and no default stands in for it: an app that lost the
 * file should not quietly run its jobs inside its requests.
 */
export class QueueConfigMissingError extends QueueError
{
    public static override readonly displayName: string = "QueueConfigMissingError";

    public override readonly code = "queue-config-missing" as const;

    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Queue config key '${missingKey}' is not set. The Queue module needs a 'config/queue.ts' file ` +
            "in your app, exporting at least the default connection and the connection map. Copy the template at " +
            "'packages/create-voltis/template/config/queue.ts' into your app's 'config/' directory and reboot.",
            options
        );
        this.name = "QueueConfigMissingError";
        this.missingKey = missingKey;
    }
}

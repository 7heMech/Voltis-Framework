import { SessionError } from "#voltis/modules/Session/Errors/SessionError";

/**
 * Thrown by `SessionFrameworkModule.register` when a required `session.*`
 * config key is absent at boot. Every app ships `config/session.ts`, so a
 * missing key means a missing file, and no default stands in for it: an app
 * that lost the file should not quietly run with a cookie name and a store
 * it never chose.
 */
export class SessionConfigMissingError extends SessionError
{
    public static override readonly displayName: string = "SessionConfigMissingError";

    public override readonly code = "session-config-missing" as const;

    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Session config key '${missingKey}' is not set. The Session module needs a 'config/session.ts' file ` +
            "in your app, exporting at least the driver and the cookie's name. Copy the template at " +
            "'packages/create-voltis/template/config/session.ts' into your app's 'config/' directory and reboot.",
            options
        );
        this.name = "SessionConfigMissingError";
        this.missingKey = missingKey;
    }
}

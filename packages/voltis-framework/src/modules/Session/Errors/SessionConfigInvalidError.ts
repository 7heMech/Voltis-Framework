import { SessionError } from "#voltis/modules/Session/Errors/SessionError";

/**
 * Thrown at boot when a `session.*` value is present but wrong: an unknown
 * driver, a table name that is not an identifier, a duration outside its
 * domain, a cookie the cookie jar would refuse or write unencrypted. The
 * sibling of `SessionConfigMissingError`, which covers absence.
 */
export class SessionConfigInvalidError extends SessionError
{
    public static override readonly displayName: string = "SessionConfigInvalidError";

    public override readonly code = "session-config-invalid" as const;

    public readonly configKeyPath: string;

    public constructor(configKeyPath: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Session config value '${configKeyPath}' is invalid: ${problemDescription} ` +
            "Fix it in your app's config and reboot.",
            options
        );
        this.name = "SessionConfigInvalidError";
        this.configKeyPath = configKeyPath;
    }
}

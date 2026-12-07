import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown at boot when an `auth.*` value is present but wrong: a page
 * that is not a path inside the app, a length of time outside what its
 * use can carry, a table name that is not an identifier, a queue
 * connection `config/queue.ts` does not declare. It is also thrown at
 * boot for an empty `app.url` in an app whose auth mail carries links;
 * when an email is handed over with `auth.mail.queued` on in an app
 * with no queue; and by `auth:install-tables` for a users table
 * declared in a schema of its own, which the command cannot place. The
 * sibling of `AuthConfigMissingError`, which covers absence.
 *
 * The message names the key, or the users table, and what it must be,
 * and never repeats the value that was found there.
 */
export class AuthConfigInvalidError extends AuthError
{
    public static override readonly displayName: string = "AuthConfigInvalidError";

    public override readonly code = "auth-config-invalid" as const;

    public readonly configKeyPath: string;

    public constructor(configKeyPath: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Auth config value '${configKeyPath}' is invalid: ${problemDescription} ` +
            "Fix it in your app's config and reboot.",
            options
        );
        this.name = "AuthConfigInvalidError";
        this.configKeyPath = configKeyPath;
    }
}

import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown when a framework module the Auth module relies on is not in the
 * application's kernel: the Database module, which users are read and
 * written through, the Mail module, which sends auth's emails, or the
 * Http module, whose URL generator builds the address a mailed link
 * opens. The first call that needs the missing module throws it.
 *
 * Every application Voltis boots registers all of the framework's
 * modules, so only a kernel built by hand, as a test builds one, can
 * meet this. It is not a config value an app can change.
 */
export class AuthFrameworkModuleMissingError extends AuthError
{
    public static override readonly displayName: string = "AuthFrameworkModuleMissingError";

    public override readonly code = "auth-framework-module-missing" as const;

    /** The framework module that is missing, such as `Http`. */
    public readonly moduleName: string;

    /**
     * What the Auth module needs it for, as the start of a sentence,
     * such as `Auth sends its emails through the Mail module`.
     */
    public readonly neededFor: string;

    public constructor(moduleName: string, neededFor: string, options?: { cause?: unknown })
    {
        super(
            `${neededFor}, and this application's kernel has no ${moduleName} module. Every application Voltis boots ` +
            `registers all of the framework's modules, so this kernel was built by hand, as a test builds one: add the ` +
            `${moduleName} module to it.`,
            options
        );
        this.name = "AuthFrameworkModuleMissingError";
        this.moduleName = moduleName;
        this.neededFor = neededFor;
    }
}

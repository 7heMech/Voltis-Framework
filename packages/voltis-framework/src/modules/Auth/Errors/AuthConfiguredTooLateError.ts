import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `Auth.configure()` called once every module has booted, as
 * from a request, a command's `handle()` or a timer. The users table must
 * be known before the server takes its first request, so the call is
 * made in the `boot()` of the module that declares the table.
 */
export class AuthConfiguredTooLateError extends AuthError
{
    public static override readonly displayName: string = "AuthConfiguredTooLateError";

    public override readonly code = "auth-configured-too-late" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Auth.configure() was called after every module had booted. It is called in the boot() of the one module " +
            "that declares the app's users table.",
            options
        );
        this.name = "AuthConfiguredTooLateError";
    }
}

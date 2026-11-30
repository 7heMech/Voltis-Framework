import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by a second call to `Auth.configure()`. An app has one users
 * table, declared by one module, so the call is made once. A second
 * call would replace the table every user is read from while requests
 * are being served.
 */
export class AuthAlreadyConfiguredError extends AuthError
{
    public static override readonly displayName: string = "AuthAlreadyConfiguredError";

    public override readonly code = "auth-already-configured" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Auth.configure() was called a second time. It is called once, in the boot() of the one module that declares " +
            "the app's users table.",
            options
        );
        this.name = "AuthAlreadyConfiguredError";
    }
}

import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by the first use of auth in an app that never called
 * `Auth.configure()`: the framework cannot find the users table by
 * itself, since it is the app's own. The HTTP server throws it as it
 * starts when a route runs `LoadAuthenticatedUserMiddleware`, so such
 * an app does not start. An app that uses no auth configures nothing,
 * and takes that middleware out of its web group.
 */
export class AuthNotConfiguredError extends AuthError
{
    public static override readonly displayName: string = "AuthNotConfiguredError";

    public override readonly code = "auth-not-configured" as const;

    /** What needed the users table, such as `Auth.createUser()`. */
    public readonly usedBy: string;

    public constructor(usedBy: string, options?: { cause?: unknown })
    {
        super(
            `${usedBy} needs the app's users table, and Auth.configure() was never called. Call Auth.configure({ users }) ` +
            "once, in the boot() of the module that declares the users table. An app that uses no auth takes " +
            "LoadAuthenticatedUserMiddleware out of its web group instead.",
            options
        );
        this.name = "AuthNotConfiguredError";
        this.usedBy = usedBy;
    }
}

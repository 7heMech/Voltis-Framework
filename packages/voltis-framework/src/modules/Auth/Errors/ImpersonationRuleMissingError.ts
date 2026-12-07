import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `context.auth.impersonate()` when the app gave
 * `Auth.configure()` no `allowImpersonationWhen` rule. With no rule
 * nobody may sign in as another user, so the call is a mistake in the
 * app's code, not a refusal of this one user.
 */
export class ImpersonationRuleMissingError extends AuthError
{
    public static override readonly displayName: string = "ImpersonationRuleMissingError";

    public override readonly code = "auth-impersonation-rule-missing" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "context.auth.impersonate() was called, and the app gave Auth.configure() no rule for who may sign in as " +
            "another user. Add `allowImpersonationWhen: (signedInUser, targetUser) => ...` to the object the app " +
            "passes to Auth.configure(). It must answer exactly true to allow it, and with no rule nobody is allowed.",
            options
        );
        this.name = "ImpersonationRuleMissingError";
    }
}

import { ImpersonationRefusal } from "@voltis/modules/Auth/Enums/ImpersonationRefusal";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";

/**
 * Thrown by `context.auth.impersonate()` when the signed-in user may
 * not be signed in as the user named: the app's rule did not allow it,
 * they are signed in as another user already, or they named themself.
 * Answered with a `403` whose code is `impersonation_refused`.
 */
export class ImpersonationRefusedException extends HttpException
{
    public static override readonly displayName: string = "ImpersonationRefusedException";

    /** Why it was refused. */
    public readonly refusal: ImpersonationRefusal;

    public constructor(refusal: ImpersonationRefusal, options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "impersonation_refused",
            ImpersonationRefusedException.messageFor(refusal),
            options?.cause === undefined ? undefined : { cause: options.cause }
        );
        this.name = "ImpersonationRefusedException";
        this.refusal = refusal;
    }

    private static messageFor(refusal: ImpersonationRefusal): string
    {
        switch (refusal)
        {
            case ImpersonationRefusal.AlreadyImpersonating:
                return "You are signed in as another user already. Stop that first.";
            case ImpersonationRefusal.OwnAccount:
                return "You cannot sign in as yourself.";
            case ImpersonationRefusal.Rule:
                return "You are not allowed to sign in as this user.";
            default:
                return ImpersonationRefusedException.unknownRefusal(refusal);
        }
    }

    private static unknownRefusal(refusal: never): never
    {
        throw new Error(`unknown impersonation refusal '${String(refusal)}'`);
    }
}

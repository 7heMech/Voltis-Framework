import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * Asks the app's rule whether one user may be signed in as another. It
 * is asked when an impersonation starts, on every request made while
 * one lasts, and for each open stream of one at every recheck.
 *
 * - **Only an answer of exactly `true` allows it.** Any other answer,
 *   a truthy one included, is a no.
 * - **A rule that throws is a no,** and the failure is logged on the
 *   `Auth` channel, so a fault in the rule can never leave signing in
 *   as another user open.
 * - **With no rule, nobody is allowed.**
 */
export class ImpersonationRuleCheck
{
    public static readonly displayName: string = "ImpersonationRuleCheck";

    public constructor(private readonly configuredAuth: ConfiguredAuth) {}

    /** Whether the app gave `Auth.configure()` a rule at all. */
    public get hasRule(): boolean
    {
        return this.configuredAuth.impersonationRule !== null;
    }

    public async allows(
        impersonator: { readonly id: SessionUserId; readonly user: AuthUser },
        target: { readonly id: SessionUserId; readonly user: AuthUser }
    ): Promise<boolean>
    {
        const rule = this.configuredAuth.impersonationRule;

        if (rule === null)
        {
            return false;
        }

        try
        {
            const answer: unknown = await rule(impersonator.user, target.user);

            return answer === true;
        }
        catch (ruleFailure)
        {
            log().channel("Auth").error(
                "The allowImpersonationWhen rule given to Auth.configure() threw, so signing in as another user was " +
                "refused for the two users below. A rule that throws is always read as a no. Fix the rule: it is asked " +
                "when signing in as another user starts, on every request made while it lasts, and for each open " +
                "stream at every recheck.",
                {
                    impersonatorId: impersonator.id,
                    userId: target.id,
                    error: ThrownValueDescriber.messageOf(ruleFailure),
                    stack: ThrownValueDescriber.stackOf(ruleFailure),
                }
            );

            return false;
        }
    }
}

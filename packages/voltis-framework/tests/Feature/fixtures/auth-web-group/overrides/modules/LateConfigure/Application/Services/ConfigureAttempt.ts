// Composed over `minimal-app` as `modules/LateConfigure/Application/Services/ConfigureAttempt.ts`.
import { Auth } from "#voltis/modules/Auth/Auth";
import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/** How one call to `Auth.configure()` ended, and whether it was made inside a request's, a command's or a job's scope. */
export type ConfigureAttemptReport =
    | {
        readonly outcome: "accepted";
        readonly ranInsideAScope: boolean;
    }
    | {
        readonly outcome: "refused";
        readonly refusal: string;
        readonly code: string | null;
        readonly ranInsideAScope: boolean;
    };

/**
 * Makes one call to `Auth.configure()` with a declaration the framework
 * takes while the modules boot, and reports how it ended, so a call made
 * from a route, a command or a timer can be read back over a socket or
 * from a command's output. The declaration is a good one, so a refusal
 * can only come from when the call was made.
 */
export class ConfigureAttempt
{
    public static readonly displayName: string = "ConfigureAttempt";

    public static make(): ConfigureAttemptReport
    {
        const ranInsideAScope = RequestScope.hasActiveFrame();

        try
        {
            Auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint) });

            return { outcome: "accepted", ranInsideAScope: ranInsideAScope };
        }
        catch (refusal)
        {
            return {
                outcome: "refused",
                refusal: refusal instanceof Error ? refusal.name : String(refusal),
                code: refusal instanceof AuthError ? refusal.code : null,
                ranInsideAScope: ranInsideAScope,
            };
        }
    }
}

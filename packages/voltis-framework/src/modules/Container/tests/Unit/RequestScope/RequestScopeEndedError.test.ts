import { describe, expect, test } from "bun:test";

import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";

/**
 * The message says what the code did that came too late: a read of a
 * request-scoped service, or a call that belongs to a request, such as
 * a mail's send or a job's push. Each is named by its label, and either
 * way the message says the request's scope had ended and why.
 */
describe("RequestScopeEndedError — the message reads as what was refused", () =>
{
    test("a read, the default, says the label was read after its request scope ended", () =>
    {
        const error = new RequestScopeEndedError({ serviceLabel: "The Visit facade" });

        expect(error.message).toStartWith("The Visit facade was read after its request scope ended — ");
        expect(error.message).toContain("This read came from work that outlived the request");
        expect(error.serviceLabel).toBe("The Visit facade");
        expect(error.name).toBe("RequestScopeEndedError");
    });

    test("a call says the label was refused, never that it was read", () =>
    {
        const error = new RequestScopeEndedError({ serviceLabel: "The send of the mail 'WelcomeMail'", access: "call" });

        expect(error.message).toStartWith("The send of the mail 'WelcomeMail' was refused: its request scope had already ended — ");
        expect(error.message).toContain("This call came from work that outlived the request");
        expect(error.message).not.toContain("was read");
        expect(error.serviceLabel).toBe("The send of the mail 'WelcomeMail'");
    });

    test("both name when a job's scope ends, beside a request's and a command's", () =>
    {
        for (const access of ["read", "call"] as const)
        {
            const message = new RequestScopeEndedError({ serviceLabel: "The thing", access: access }).message;

            expect(message).toContain("when the invocation completes for console commands, and when the attempt ends for a job.");
        }
    });
});

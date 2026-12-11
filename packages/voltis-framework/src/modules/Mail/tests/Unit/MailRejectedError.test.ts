import { describe, expect, test } from "bun:test";

import { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { createWrittenTestLogRecord } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The error a refused mail is thrown as. Whether the refusal is final is
 * the driver's judgement, carried as `isPermanent`, and the message says
 * so when it is not, since an application reading only the log needs to
 * know the server may accept the same mail later. A logged refusal
 * names the mailer and the reply, never the refused addresses.
 */

/** A refusal of one recipient with `responseCode`, permanent or not as its code says. */
function refusal(responseCode: number, isPermanent: boolean): MailRejectedError
{
    return new MailRejectedError("smtp", ["ada@example.test"], responseCode, isPermanent, "the server's own words");
}

describe("MailRejectedError — permanent and temporary refusals", () =>
{
    test("isPermanent is what the driver judged, and only a temporary refusal's message says so", () =>
    {
        const permanent = refusal(550, true);
        const temporary = refusal(451, false);

        expect(permanent.isPermanent).toBe(true);
        expect(permanent.message).toBe("The mail server of the mailer 'smtp' refused a mail (550): the server's own words");
        expect(temporary.isPermanent).toBe(false);
        expect(temporary.message).toBe("The mail server of the mailer 'smtp' refused a mail (451), and said the refusal is temporary: the server's own words");
    });

    test("with no reply code, the message names none, and still says whether the refusal is temporary", () =>
    {
        const withoutCode = new MailRejectedError("smtp", [], null, false, "no code given");

        expect(withoutCode.responseCode).toBeNull();
        expect(withoutCode.message).toBe("The mail server of the mailer 'smtp' refused a mail, and said the refusal is temporary: no code given");
    });
});

describe("MailRejectedError — in a log", () =>
{
    test("a logged refusal writes the mailer, the reply code and whether it is permanent, never the refused addresses", () =>
    {
        const line = new JsonFormatter().format(createWrittenTestLogRecord({ context: { error: refusal(550, true) } }));

        expect(line).not.toContain("ada@example.test");
        expect(JSON.parse(line).context.error.properties).toMatchObject({ mailerName: "smtp", responseCode: 550, isPermanent: true });
    });
});

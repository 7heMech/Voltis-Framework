import { describe, expect, test } from "bun:test";

import { MailAttachmentRules } from "@voltis/modules/Mail/Composition/MailAttachmentRules";
import { MailAttachmentProblem } from "@voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailAttachmentError } from "@voltis/modules/Mail/Errors/MailAttachmentError";

/**
 * What an email says about a file it carries. The file's name and its
 * media type are each written into a header of the email, so these cases
 * pin that neither can hold anything that ends that header and starts
 * another, and that a refusal quotes a bad value on one line, cut short.
 */

const NUL: string = String.fromCodePoint(0x00);

const DELETE: string = String.fromCodePoint(0x7F);

const NEXT_LINE: string = String.fromCodePoint(0x85);

const LINE_SEPARATOR: string = String.fromCodePoint(0x2028);

const PARAGRAPH_SEPARATOR: string = String.fromCodePoint(0x2029);

const LONE_HIGH_SURROGATE: string = String.fromCharCode(0xD83D);

/** The phrase only the emptiness check of a name holds. */
const EMPTY_NAME_PHRASE: string = "An attachment's name must be text, and not empty.";

/** The phrase only the check of a name's characters holds. */
const UNSAFE_NAME_PHRASE: string = "An attachment's name holds a line break, a control character or broken text.";

/** The phrase only the media type check holds. */
const MEDIA_TYPE_PHRASE: string = "An attachment's media type must be written as type/subtype with nothing after it";

/** The refusal `check` gives, failing the case when it gives none. */
function refusalOf(check: () => unknown): MailAttachmentError
{
    try
    {
        check();
    }
    catch (refusal)
    {
        if (refusal instanceof MailAttachmentError)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error("Expected MailAttachmentError, and the value was accepted.");
}

describe("MailAttachmentRules.normaliseName — the name a recipient sees", () =>
{
    test("a name is kept as written, with the white space around it removed", () =>
    {
        expect(MailAttachmentRules.normaliseName("report.pdf")).toBe("report.pdf");
        expect(MailAttachmentRules.normaliseName("  Invoice 42.pdf  ")).toBe("Invoice 42.pdf");
    });

    test("a name with emoji, accents, quotes and spaces is kept: the driver is what encodes it for the header", () =>
    {
        const name = "Rechnung \u{1F642} \"März\" (final).pdf";

        expect(MailAttachmentRules.normaliseName(name)).toBe(name);
    });

    test("a very long name is kept whole", () =>
    {
        const longName = `${"n".repeat(5_000)}.pdf`;

        expect(MailAttachmentRules.normaliseName(longName)).toBe(longName);
    });

    test("a name that is not text, is empty, or is only white space is refused by the emptiness check", () =>
    {
        for (const badName of [undefined, null, 42, true, ["report.pdf"], { name: "report.pdf" }, "", "   ", "\t \t"])
        {
            const refusal = refusalOf(() => MailAttachmentRules.normaliseName(badName));

            expect(refusal.problem).toBe(MailAttachmentProblem.InvalidName);
            expect(refusal.message).toBe(EMPTY_NAME_PHRASE);
        }
    });

    // Regression: a right-to-left override in a name made "invoice", the
    // override and "fdp.exe" show as invoiceexe.pdf, hiding the file's type.
    test("direction controls are removed from a name, so it reads as the file it is", () =>
    {
        expect(MailAttachmentRules.normaliseName("invoice\u202Efdp.exe")).toBe("invoicefdp.exe");
        expect(MailAttachmentRules.normaliseName("\u2067report\u2069.pdf")).toBe("report.pdf");
    });

    test("a name of direction controls alone is empty once they are removed, and refused by the emptiness check", () =>
    {
        const refusal = refusalOf(() => MailAttachmentRules.normaliseName("\u202E\u2066 "));

        expect(refusal.problem).toBe(MailAttachmentProblem.InvalidName);
        expect(refusal.message).toBe(EMPTY_NAME_PHRASE);
    });

    test("a name holding any kind of line break is refused, never changed, since it would start another header of the email", () =>
    {
        const lineBreaks: readonly string[] = ["\r", "\n", "\r\n", NEXT_LINE, LINE_SEPARATOR, PARAGRAPH_SEPARATOR];

        for (const lineBreak of lineBreaks)
        {
            const refusal = refusalOf(() => MailAttachmentRules.normaliseName(`report.pdf${lineBreak}Bcc: attacker@evil.test`));

            expect(refusal.problem).toBe(MailAttachmentProblem.InvalidName);
            expect(refusal.message).toContain(UNSAFE_NAME_PHRASE);
        }
    });

    test("a name ending in a line break is refused, not trimmed: the line break is judged before the white space is removed", () =>
    {
        expect(refusalOf(() => MailAttachmentRules.normaliseName("report.pdf\n")).message).toContain(UNSAFE_NAME_PHRASE);
    });

    test("a name holding a control character that is not a line break is refused: a NUL, a tab, a delete", () =>
    {
        for (const control of [NUL, "\t", DELETE])
        {
            expect(refusalOf(() => MailAttachmentRules.normaliseName(`re${control}port.pdf`)).message).toContain(UNSAFE_NAME_PHRASE);
        }
    });

    test("a name holding a lone surrogate is refused, never repaired", () =>
    {
        const refusal = refusalOf(() => MailAttachmentRules.normaliseName(`report${LONE_HIGH_SURROGATE}.pdf`));

        expect(refusal.problem).toBe(MailAttachmentProblem.InvalidName);
        expect(refusal.message).toContain(UNSAFE_NAME_PHRASE);
    });

    test("a refusal of a name never repeats the name", () =>
    {
        const refusal = refusalOf(() => MailAttachmentRules.normaliseName("secret-report.pdf\r\nBcc: attacker@evil.test"));

        expect(refusal.message).not.toContain("secret-report");
        expect(refusal.message).not.toContain("attacker");
    });
});

describe("MailAttachmentRules.normaliseMediaType — the type an email declares for a file", () =>
{
    test("a type written as type/subtype is accepted, and written in lower case", () =>
    {
        expect(MailAttachmentRules.normaliseMediaType("application/pdf")).toBe("application/pdf");
        expect(MailAttachmentRules.normaliseMediaType("Application/PDF")).toBe("application/pdf");
        expect(MailAttachmentRules.normaliseMediaType("IMAGE/SVG+XML")).toBe("image/svg+xml");
    });

    test("the registered types with dots, hyphens and a plus in their names are accepted", () =>
    {
        const registered: readonly string[] = [
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.ms-excel",
            "image/svg+xml",
            "text/csv",
            "application/x-7z-compressed",
            "application/octet-stream",
        ];

        expect(registered.map((mediaType) => MailAttachmentRules.normaliseMediaType(mediaType))).toEqual([...registered]);
    });

    test("a type with a parameter after it is refused, the harmless charset parameter included", () =>
    {
        for (const withParameter of ["text/plain; charset=utf-8", "text/plain;charset=utf-8", "application/pdf; name=\"x.pdf\""])
        {
            const refusal = refusalOf(() => MailAttachmentRules.normaliseMediaType(withParameter));

            expect(refusal.problem).toBe(MailAttachmentProblem.InvalidMediaType);
            expect(refusal.message).toContain(MEDIA_TYPE_PHRASE);
        }
    });

    test("a type with no slash, with two, with an empty part, or a wildcard is refused", () =>
    {
        const misshapen: readonly string[] = ["pdf", "application", "a/b/c", "text/", "/plain", "/", "*/*", "text/*", "", " ", " text/plain", "text/plain ", "text / plain"];

        for (const mediaType of misshapen)
        {
            const refusal = refusalOf(() => MailAttachmentRules.normaliseMediaType(mediaType));

            expect(refusal.problem).toBe(MailAttachmentProblem.InvalidMediaType);
            expect(refusal.message).toContain(MEDIA_TYPE_PHRASE);
        }
    });

    test("a type that tries to add a header with a line break is refused, at the end of the value as well as inside it", () =>
    {
        const injections: readonly string[] = [
            "text/plain\r\nBcc: attacker@evil.test",
            "text/plain\n",
            `text/plain${LINE_SEPARATOR}`,
            `text/pl${NUL}ain`,
            "text/plain; charset=x\r\nBcc: attacker@evil.test",
        ];

        for (const injection of injections)
        {
            expect(refusalOf(() => MailAttachmentRules.normaliseMediaType(injection)).problem).toBe(MailAttachmentProblem.InvalidMediaType);
        }
    });

    test("a type with a character outside ASCII is refused", () =>
    {
        expect(refusalOf(() => MailAttachmentRules.normaliseMediaType("text/pläin")).problem).toBe(MailAttachmentProblem.InvalidMediaType);
        expect(refusalOf(() => MailAttachmentRules.normaliseMediaType("\u{1F642}/plain")).problem).toBe(MailAttachmentProblem.InvalidMediaType);
    });

    test("a type that is not text is refused, the message naming its kind", () =>
    {
        expect(refusalOf(() => MailAttachmentRules.normaliseMediaType(42)).message).toEndWith("Got a value of type number.");
        expect(refusalOf(() => MailAttachmentRules.normaliseMediaType(undefined)).message).toEndWith("Got a value of type undefined.");
        expect(refusalOf(() => MailAttachmentRules.normaliseMediaType(null)).message).toEndWith("Got a value of type object.");
    });

    test("the message quotes a refused type on one line, its line breaks shown as spaces", () =>
    {
        const refusal = refusalOf(() => MailAttachmentRules.normaliseMediaType("text/plain; charset=x\r\nBcc: attacker@evil.test"));

        expect(refusal.message).toEndWith("Got \"text/plain; charset=x Bcc: attacker@evil.test\".");
        expect(refusal.message.includes("\n")).toBe(false);
        expect(refusal.message.includes("\r")).toBe(false);
    });
});

describe("MailAttachmentRules.quoteForMessage — a refused value as a message repeats it", () =>
{
    test("text is quoted, with a quote inside it escaped", () =>
    {
        expect(MailAttachmentRules.quoteForMessage("report.pdf")).toBe("\"report.pdf\"");
        expect(MailAttachmentRules.quoteForMessage("say \"hi\".pdf")).toBe("\"say \\\"hi\\\".pdf\"");
    });

    test("only the first 80 characters of a long value are repeated", () =>
    {
        const quoted = MailAttachmentRules.quoteForMessage("v".repeat(500));

        expect(quoted).toBe(`"${"v".repeat(80)}"`);
    });

    test("a cut that would land in the middle of an emoji is made before it", () =>
    {
        const quoted = MailAttachmentRules.quoteForMessage(`${"v".repeat(79)}\u{1F642}.pdf`);

        expect(quoted).toBe(`"${"v".repeat(79)}"`);
        expect(quoted.isWellFormed()).toBe(true);
    });

    test("control characters and line breaks are shown as single spaces, so the quoted value is one line", () =>
    {
        const quoted = MailAttachmentRules.quoteForMessage(`first\r\nsecond${NUL}${LINE_SEPARATOR}third`);

        expect(quoted).toBe("\"first second third\"");
    });

    test("a value that is not text is named by its kind, never written out", () =>
    {
        expect(MailAttachmentRules.quoteForMessage(42)).toBe("a value of type number");
        expect(MailAttachmentRules.quoteForMessage({ secret: "token" })).toBe("a value of type object");
        expect(MailAttachmentRules.quoteForMessage(undefined)).toBe("a value of type undefined");
    });
});

describe("MailAttachmentRules.quotePathForMessage — a path as a message repeats it", () =>
{
    /** The ellipsis (…) a quoted path starts with when its start was cut off. */
    const ELLIPSIS: string = "\u2026";

    test("a path of up to 160 characters is quoted whole", () =>
    {
        expect(MailAttachmentRules.quotePathForMessage("storage/reports/march.pdf")).toBe("\"storage/reports/march.pdf\"");
        expect(MailAttachmentRules.quotePathForMessage("p".repeat(160))).toBe(`"${"p".repeat(160)}"`);
    });

    // Regression: a long path was cut to its start, which names the folders
    // and leaves out the file the message is about.
    test("a longer path keeps its last 160 characters after an ellipsis, so the file is named", () =>
    {
        const quoted = MailAttachmentRules.quotePathForMessage(`${"folder/".repeat(40)}march.pdf`);

        expect(quoted).toBe(`"${ELLIPSIS}${`${"folder/".repeat(40)}march.pdf`.slice(-160)}"`);
        expect(quoted).toEndWith("march.pdf\"");
    });

    test("a cut that would begin in the middle of an emoji begins after it, so the quoted path is well-formed", () =>
    {
        const quoted = MailAttachmentRules.quotePathForMessage(`start\u{1F642}${"p".repeat(159)}`);

        expect(quoted).toBe(`"${ELLIPSIS}${"p".repeat(159)}"`);
        expect(quoted.isWellFormed()).toBe(true);
    });

    test("a line break in a path is shown as a space, so the quoted path is one line", () =>
    {
        expect(MailAttachmentRules.quotePathForMessage("storage/a\r\nb.pdf")).toBe("\"storage/a b.pdf\"");
    });
});

import { describe, expect, test } from "bun:test";

import { MailHeaderRules } from "#voltis/modules/Mail/Composition/MailHeaderRules";
import { InvalidMailHeaderError } from "#voltis/modules/Mail/Errors/InvalidMailHeaderError";

/**
 * The custom headers a mail asks for. A header's name and value are both
 * written into the email as they are, so these cases pin that neither can
 * end its header and start another, and that a mail can never write a
 * header the framework writes itself, such as a second `Bcc`.
 */

const NUL: string = String.fromCodePoint(0x00);

const DELETE: string = String.fromCodePoint(0x7F);

const NEXT_LINE: string = String.fromCodePoint(0x85);

const LINE_SEPARATOR: string = String.fromCodePoint(0x2028);

const PARAGRAPH_SEPARATOR: string = String.fromCodePoint(0x2029);

const LONE_HIGH_SURROGATE: string = String.fromCharCode(0xD83D);

/** The phrase only the check of a header's name holds. */
const NAME_PHRASE: string = "a header's name is letters, digits and hyphens.";

/** The phrase only the check for a header the framework writes holds. */
const FRAMEWORK_HEADER_PHRASE: string = "it is one the framework writes itself.";

/** The phrase only the check of a value's type and emptiness holds. */
const EMPTY_VALUE_PHRASE: string = "its value must be text, and not empty.";

/** The phrase only the check of a value's characters holds. */
const UNSAFE_VALUE_PHRASE: string = "its value holds a line break, a control character or broken text.";

/** Every header the framework writes itself, with what its refusal tells the reader to do instead. */
const FRAMEWORK_HEADERS: readonly (readonly [string, string])[] = [
    ["From", "Set the sender with from()."],
    ["Sender", "Set the sender with from()."],
    ["To", "Name the recipients with to()."],
    ["Cc", "Name the recipients with cc()."],
    ["Bcc", "Name the recipients with bcc()."],
    ["Reply-To", "Set it with replyTo()."],
    ["Subject", "Set it as the mail's subject."],
    ["Date", "The framework writes the time the mail is sent."],
    ["Message-ID", "The framework gives every mail its id."],
    ["MIME-Version", "The framework writes the mail's structure."],
    ["Content-Type", "The framework writes the mail's structure."],
    ["Content-Transfer-Encoding", "The framework writes the mail's structure."],
];

/** The refusal `normalise()` gives `headers`, failing the case when it gives none. */
function refusalOf(headers: unknown): InvalidMailHeaderError
{
    try
    {
        MailHeaderRules.normalise(headers);
    }
    catch (refusal)
    {
        if (refusal instanceof InvalidMailHeaderError)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error("Expected InvalidMailHeaderError, and the headers were accepted.");
}

describe("MailHeaderRules.normalise — headers a mail may write", () =>
{
    test("no headers, given as undefined or null, is an empty list", () =>
    {
        expect(MailHeaderRules.normalise(undefined)).toEqual([]);
        expect(MailHeaderRules.normalise(null)).toEqual([]);
        expect(MailHeaderRules.normalise({})).toEqual([]);
    });

    test("each header is kept with its name as written, in the order written, its value's outer white space removed", () =>
    {
        const headers = MailHeaderRules.normalise({
            "List-Unsubscribe": "  <https://example.test/unsubscribe>  ",
            "X-Entity-Ref-ID": "order-42",
            "x-1": "one",
        });

        expect(headers).toEqual([
            { name: "List-Unsubscribe", value: "<https://example.test/unsubscribe>" },
            { name: "X-Entity-Ref-ID", value: "order-42" },
            { name: "x-1", value: "one" },
        ]);
    });

    test("a value with emoji, accents, a colon and angle brackets is kept as written", () =>
    {
        const value = "Grüße \u{1F642}: <mailto:unsubscribe@example.test>, <https://example.test/u?a=1&b=2>";

        expect(MailHeaderRules.normalise({ "X-Note": value })).toEqual([{ name: "X-Note", value: value }]);
    });

    test("a very long value is kept whole: folding a long header is the driver's work", () =>
    {
        const longValue = "token ".repeat(2_000).trim();

        expect(MailHeaderRules.normalise({ "X-Long": longValue })[0]?.value).toBe(longValue);
    });

    test("headers are read from the object's own fields only, never from what it inherits", () =>
    {
        const inheritsAHeader: unknown = Object.create({ "X-Inherited": "1" });

        expect(MailHeaderRules.normalise(inheritsAHeader)).toEqual([]);
    });
});

describe("MailHeaderRules.normalise — what is not a set of headers", () =>
{
    test("text, a number, a boolean and a list are refused by the check of what was given, with no header named", () =>
    {
        for (const notHeaders of ["X-Custom: 1", 42, true, [["X-Custom", "1"]], [{ "X-Custom": "1" }]])
        {
            const refusal = refusalOf(notHeaders);

            expect(refusal.headerName).toBe("");
            expect(refusal.message).toContain("headers are an object of header names and their values");
        }
    });
});

describe("MailHeaderRules.normalise — a header's name", () =>
{
    test("a name holding anything but letters, digits and hyphens is refused by the name check", () =>
    {
        const badNames: readonly string[] = [
            "",
            "X Custom",
            "X:Custom",
            "X-Custom:",
            "X_Custom",
            "X.Custom",
            "X-Cüstom",
            "X-\u{1F642}",
            "__proto__",
            "X-Custom\r\nBcc",
            "X-Custom\n",
            `X-Custom${NUL}`,
            ` X-Custom`,
        ];

        for (const badName of badNames)
        {
            expect(refusalOf({ [badName]: "value" }).message).toContain(NAME_PHRASE);
        }
    });

    // Regression: the refused name was repeated as it was written, so an
    // error's message, and the log line made from it, held real line breaks.
    test("a name that tries to write a second header is refused by the name check, and repeated on one line in the error and its message", () =>
    {
        const refusal = refusalOf({ "X-Custom\r\nBcc: attacker@evil.test\r\nX-Rest": "value" });

        expect(refusal.message).toContain(NAME_PHRASE);
        expect(refusal.headerName).toBe("X-Custom Bcc: attacker@evil.test X-Rest");
        expect(refusal.message).not.toMatch(/[\r\n]/);
    });

    test("a refused name of any length is carried cut to its first 64 characters", () =>
    {
        const longBadName = `${"n".repeat(200)} `;

        expect(refusalOf({ [longBadName]: "value" }).headerName).toBe("n".repeat(64));
    });

    test("each header the framework writes itself is refused, in the case it is usually written, in lower case and in upper case, with the way a mail sets it", () =>
    {
        for (const [headerName, ownWayToSetIt] of FRAMEWORK_HEADERS)
        {
            for (const spelling of [headerName, headerName.toLowerCase(), headerName.toUpperCase()])
            {
                const refusal = refusalOf({ [spelling]: "value" });

                expect(refusal.headerName).toBe(spelling);
                expect(refusal.message).toContain(`${FRAMEWORK_HEADER_PHRASE} ${ownWayToSetIt}`);
            }
        }
    });

    test("a header whose name only starts like one the framework writes is the mail's own to set", () =>
    {
        const headers = MailHeaderRules.normalise({ "To-Do": "1", "Content-Language": "en", "X-From": "elsewhere", "Subjects": "many" });

        expect(headers.map((header) => header.name)).toEqual(["To-Do", "Content-Language", "X-From", "Subjects"]);
    });

    test("a mail cannot add recipients through a Bcc header beside an allowed one: the whole set is refused", () =>
    {
        const refusal = refusalOf({ "X-Allowed": "1", "bCc": "attacker@evil.test" });

        expect(refusal.headerName).toBe("bCc");
        expect(refusal.message).toContain("Name the recipients with bcc().");
    });
});

describe("MailHeaderRules.normalise — a header's value", () =>
{
    test("a value that is not text, is empty, or is only white space is refused by the emptiness check", () =>
    {
        for (const badValue of [42, true, null, undefined, ["a"], { a: 1 }, "", "   ", "\t"])
        {
            const refusal = refusalOf({ "X-Custom": badValue });

            expect(refusal.headerName).toBe("X-Custom");
            expect(refusal.message).toContain(EMPTY_VALUE_PHRASE);
        }
    });

    test("a value holding any kind of line break is refused, never changed, since it would start another header", () =>
    {
        const lineBreaks: readonly string[] = ["\r", "\n", "\r\n", NEXT_LINE, LINE_SEPARATOR, PARAGRAPH_SEPARATOR];

        for (const lineBreak of lineBreaks)
        {
            const refusal = refusalOf({ "X-Custom": `value${lineBreak}Bcc: attacker@evil.test` });

            expect(refusal.message).toContain(UNSAFE_VALUE_PHRASE);
            expect(refusal.message).toContain("A line break in a header's value would start another header.");
        }
    });

    test("a value ending in a line break is refused, not trimmed: the line break is judged before the white space is removed", () =>
    {
        expect(refusalOf({ "X-Custom": "value\r\n" }).message).toContain(UNSAFE_VALUE_PHRASE);
        expect(refusalOf({ "X-Custom": "\nvalue" }).message).toContain(UNSAFE_VALUE_PHRASE);
    });

    test("a value holding a control character that is not a line break is refused: a NUL, an escape, a tab, a delete", () =>
    {
        for (const control of [NUL, String.fromCodePoint(0x1B), "\t", DELETE])
        {
            expect(refusalOf({ "X-Custom": `val${control}ue` }).message).toContain(UNSAFE_VALUE_PHRASE);
        }
    });

    test("a value holding a lone surrogate is refused, never repaired", () =>
    {
        expect(refusalOf({ "X-Custom": `value${LONE_HIGH_SURROGATE}` }).message).toContain(UNSAFE_VALUE_PHRASE);
    });

    test("a refusal names the header and never repeats the value", () =>
    {
        const refusal = refusalOf({ "X-Custom": "secret-token\r\nBcc: attacker@evil.test" });

        expect(refusal.headerName).toBe("X-Custom");
        expect(refusal.message).toStartWith("The header 'X-Custom' of a mail cannot be written: ");
        expect(refusal.message).not.toContain("secret-token");
        expect(refusal.message).not.toContain("attacker");
    });

    test("the first bad header refuses the set, so nothing after it is judged", () =>
    {
        const refusal = refusalOf({ "X-First": "ok", "X-Second": "", "X Third": "never reached" });

        expect(refusal.headerName).toBe("X-Second");
        expect(refusal.message).toContain(EMPTY_VALUE_PHRASE);
    });
});

import { describe, expect, test } from "bun:test";

import { PlainTextTemplate } from "@voltis/modules/Mail/Composition/PlainTextTemplate";
import { InvalidPlainTextValueError } from "@voltis/modules/Mail/Errors/InvalidPlainTextValueError";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * The `text` tag, which writes a mail's plain-text body. A body is sent
 * as it is built, so these cases pin what a reader would otherwise find
 * in their inbox: the indentation of the method the template was written
 * in, the words `undefined` or `[object Object]` where a value was
 * meant, and control characters a value carried in, which a terminal or
 * a mail client may act on.
 */

const NUL: string = String.fromCodePoint(0x00);

const BELL: string = String.fromCodePoint(0x07);

const ESCAPE: string = String.fromCodePoint(0x1B);

const DELETE: string = String.fromCodePoint(0x7F);

const CONTROL_SEQUENCE_INTRODUCER: string = String.fromCodePoint(0x9B);

const LINE_SEPARATOR: string = String.fromCodePoint(0x2028);

const PARAGRAPH_SEPARATOR: string = String.fromCodePoint(0x2029);

const LONE_HIGH_SURROGATE: string = String.fromCharCode(0xD83D);

/** The refusal the tag gives a body holding `value` as its only value, failing the case when it gives none. */
function refusalOf(value: unknown): InvalidPlainTextValueError
{
    try
    {
        PlainTextTemplate.compose(["Dear ", ","], [value]);
    }
    catch (refusal)
    {
        if (refusal instanceof InvalidPlainTextValueError)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error("Expected InvalidPlainTextValueError, and the value was written into the body.");
}

describe("text — the indentation a template shares with the method it is written in", () =>
{
    test("the shared indentation and the first and last blank lines are removed, and a blank line between paragraphs is kept", () =>
    {
        const body = text`
            Welcome, ${ "Ada" }.

            Confirm your email address: ${ "https://example.test/verify" }
        `;

        expect(body).toBe("Welcome, Ada.\n\nConfirm your email address: https://example.test/verify");
    });

    test("a line indented further than the rest keeps the extra indentation", () =>
    {
        const body = text`
            Your order:
                - one lamp
                - two chairs
            Thank you.
        `;

        expect(body).toBe("Your order:\n    - one lamp\n    - two chairs\nThank you.");
    });

    test("a line that begins with a value has the indentation before the value removed, as any other line has", () =>
    {
        const body = text`
            ${ "Ada" }, welcome.
                ${ "An indented line that begins with a value." }
        `;

        expect(body).toBe("Ada, welcome.\n    An indented line that begins with a value.");
    });

    test("a line holding only a value counts as a line of the template, so it sets the shared indentation when it is the shallowest", () =>
    {
        const body = text`
            ${ "Title" }
                the body, indented under it
        `;

        expect(body).toBe("Title\n    the body, indented under it");
    });

    test("spaces written after a value on its own line are kept: only the start of a line is indentation", () =>
    {
        const body = text`
            ${ "Total:" }    ${ 42 }
        `;

        expect(body).toBe("Total:    42");
    });

    test("a template with no indentation, on one line or several, is left as it was written", () =>
    {
        expect(text`Hello ${ "Ada" }, welcome.`).toBe("Hello Ada, welcome.");
        expect(PlainTextTemplate.compose(["first\nsecond ", "\nthird"], ["line"])).toBe("first\nsecond line\nthird");
    });

    test("a template with no text and no values is an empty body", () =>
    {
        expect(text``).toBe("");
    });

    test("tabs are removed as indentation as spaces are", () =>
    {
        const body = PlainTextTemplate.compose(["\n\t\tHello ", ",\n\t\t\tindented under it\n\t"], ["Ada"]);

        expect(body).toBe("Hello Ada,\n\tindented under it");
    });

    test("indentation is counted in characters, so a line of a tab and two spaces shares three with a line of four spaces", () =>
    {
        const body = PlainTextTemplate.compose(["\n\t  first\n    second\n"], []);

        expect(body).toBe("first\n second");
    });

    test("a line of white space alone is left out of the count, so an empty line between paragraphs does not cancel the indentation", () =>
    {
        const body = PlainTextTemplate.compose(["\n    first\n  \n    second\n"], []);

        expect(body).toBe("first\n\nsecond");
    });

    test("only the first and the last blank line are removed: a second one at either end is the author's, and stays", () =>
    {
        const body = PlainTextTemplate.compose(["\n\n    body\n\n"], []);

        expect(body).toBe("\nbody\n");
    });

    test("a carriage return and line feed in the template, or a carriage return alone, is read as one line break", () =>
    {
        expect(PlainTextTemplate.compose(["\r\n    Hello\r\n    World\r\n"], [])).toBe("Hello\nWorld");
        expect(PlainTextTemplate.compose(["\r    Hello\r    World\r"], [])).toBe("Hello\nWorld");
    });
});

describe("text — a value written into the body", () =>
{
    test("a value holding line breaks is written as it is: its own lines are not unindented with the template's", () =>
    {
        const body = text`
            Notes:
            ${ "first line\n        second line, with its own indentation" }
        `;

        expect(body).toBe("Notes:\nfirst line\n        second line, with its own indentation");
    });

    test("a value's leading spaces never change the indentation the template shares", () =>
    {
        const body = PlainTextTemplate.compose(["\n        first\n        ", "\n"], ["\nsecond, starting at the margin"]);

        expect(body).toBe("first\n\nsecond, starting at the margin");
    });

    test("a carriage return and line feed in a value, a carriage return alone, and the line and paragraph separators each become one line feed", () =>
    {
        const value = `a\r\nb\rc${LINE_SEPARATOR}d${PARAGRAPH_SEPARATOR}e`;

        expect(text`${ value }`).toBe("a\nb\nc\nd\ne");
    });

    test("control characters are removed from a value, and a tab and a line feed are kept", () =>
    {
        const value = `col1\tcol2\nnext${NUL}${BELL}${DELETE}${CONTROL_SEQUENCE_INTRODUCER} line`;

        expect(text`${ value }`).toBe("col1\tcol2\nnext line");
    });

    test("a terminal escape sequence in a value loses its escape character, so a terminal showing the body does not act on it", () =>
    {
        const value = `${ESCAPE}[31mred${ESCAPE}[0m ${ESCAPE}]0;window title${BELL}`;
        const body = text`${ value }`;

        expect(body).toBe("[31mred[0m ]0;window title");
        expect(body.includes(ESCAPE)).toBe(false);
    });

    test("plain text has no markup, so a value's angle brackets, ampersands and quotes are written as they are", () =>
    {
        expect(text`${ "<b>Tom & \"Jerry\"</b>" }`).toBe("<b>Tom & \"Jerry\"</b>");
    });

    test("emoji and accented letters in a value are written whole", () =>
    {
        expect(text`Hi ${ "José \u{1F642}" }`).toBe("Hi José \u{1F642}");
    });

    test("a finite number and a bigint are written as their digits, zero and a negative number included", () =>
    {
        expect(text`${ 42 } ${ 0 } ${ -1.5 } ${ 10n }`).toBe("42 0 -1.5 10");
    });

    test("an empty string leaves its place blank, which is how a template leaves a value out", () =>
    {
        expect(text`Dear ${ "" }customer`).toBe("Dear customer");
    });

    test("a very long value is written whole", () =>
    {
        const longValue = "word ".repeat(50_000);

        expect(text`${ longValue }`).toBe(longValue);
    });
});

describe("text — a value that is not text or a number", () =>
{
    test("each kind of value that would be written as words is refused, the message saying what it was", () =>
    {
        const refused: readonly (readonly [unknown, string])[] = [
            [undefined, "A value in a text`…` body is undefined, near"],
            [null, "is null, near"],
            [true, "is a boolean, near"],
            [false, "is a boolean, near"],
            [{ name: "Ada" }, "is an object, near"],
            [new Date(0), "is an object, near"],
            [["Ada"], "is an array, near"],
            [() => "Ada", "is a function, which was most likely meant to be called, near"],
            [Promise.resolve("Ada"), "is a Promise, which must be awaited first, near"],
            [Number.NaN, "is a number that is not finite, near"],
            [Number.POSITIVE_INFINITY, "is a number that is not finite, near"],
            [Number.NEGATIVE_INFINITY, "is a number that is not finite, near"],
            [Symbol("ada"), "is a symbol, near"],
        ];

        for (const [value, phrase] of refused)
        {
            expect(refusalOf(value).message).toContain(phrase);
        }
    });

    test("an object that can write itself as text is still refused, and is never asked to", () =>
    {
        let wasAskedForText = false;
        const selfDescribing = {
            toString: function(): string
            {
                wasAskedForText = true;

                return "Ada";
            },
        };

        expect(refusalOf(selfDescribing).message).toContain("is an object, near");
        expect(wasAskedForText).toBe(false);
    });

    test("a value holding a lone surrogate is refused as broken text, never repaired", () =>
    {
        expect(refusalOf(`Ada${LONE_HIGH_SURROGATE}`).message).toContain("is broken text (it holds a lone surrogate), near");
    });

    test("the refusal counts the bad value from zero and quotes the body just before it, so the place in the template can be found", () =>
    {
        let refusal: unknown = null;

        try
        {
            text`
                Dear ${ "Ada" },
                your order ${ undefined } has shipped.
            `;
        }
        catch (thrown)
        {
            refusal = thrown;
        }

        expect(refusal).toBeInstanceOf(InvalidPlainTextValueError);
        expect((refusal as InvalidPlainTextValueError).valueIndex).toBe(1);
        expect((refusal as InvalidPlainTextValueError).message).toContain("near \"\\nDear Ada,\\nyour order \".");
        expect((refusal as InvalidPlainTextValueError).message).toEndWith("A value there is text or a number. Write an empty string to leave a place blank.");
    });

    test("the quoted body is its last 40 characters, however long the body before the value is", () =>
    {
        let refusal: unknown = null;

        try
        {
            PlainTextTemplate.compose([`${"a".repeat(100)}${"b".repeat(40)}`, ""], [null]);
        }
        catch (thrown)
        {
            refusal = thrown;
        }

        expect((refusal as InvalidPlainTextValueError).message).toContain(`near "${"b".repeat(40)}".`);
        expect((refusal as InvalidPlainTextValueError).message).not.toContain("a".repeat(5));
    });

    test("the first bad value is the one refused, and nothing is returned for the body", () =>
    {
        let body: string | null = null;
        let refusal: unknown = null;

        try
        {
            body = text`${ null } and ${ undefined }`;
        }
        catch (thrown)
        {
            refusal = thrown;
        }

        expect(body).toBeNull();
        expect((refusal as InvalidPlainTextValueError).valueIndex).toBe(0);
        expect((refusal as InvalidPlainTextValueError).message).toContain("is null, near");
    });
});

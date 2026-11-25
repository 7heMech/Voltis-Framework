import { InvalidPlainTextValueError } from "@voltis/modules/Mail/Errors/InvalidPlainTextValueError";

/**
 * Builds the text the `text` tag returns: a plain-text body written as a
 * template in a method, with the method's indentation removed and each
 * value made safe to place in it.
 *
 * Plain text has no markup, so nothing is escaped: `<b>` in a value is
 * shown as `<b>`. What a value could still carry into a body is a control
 * character, which a mail client or a terminal may act on, so those are
 * removed, and a value that is not text or a number is refused, so
 * `[object Object]` or `undefined` is never sent.
 */
export class PlainTextTemplate
{
    public static readonly displayName: string = "PlainTextTemplate";

    private static readonly CARRIAGE_RETURN_LINE_BREAK: RegExp = /\r\n?/g;

    private static readonly LINE_OR_PARAGRAPH_SEPARATOR: RegExp = /[\p{Zl}\p{Zp}]/gu;

    // Every control character but a tab and a line feed.
    private static readonly REMOVED_CONTROL_CHARACTER: RegExp = /[^\P{Cc}\t\n]/gu;

    private static readonly LEADING_BLANK_LINE: RegExp = /^[ \t]*\n/;

    private static readonly TRAILING_BLANK_LINE: RegExp = /\n[ \t]*$/;

    private static readonly NEARBY_TEXT_LENGTH: number = 40;

    /**
     * The body: the template's own text with its common indentation and
     * its first and last blank lines removed, and each value written in
     * its place.
     */
    public static compose(templateStrings: readonly string[], values: readonly unknown[]): string
    {
        const ownText = templateStrings.map((templateString) =>
            templateString.replace(PlainTextTemplate.CARRIAGE_RETURN_LINE_BREAK, "\n")
        );
        const indentationLength = PlainTextTemplate.commonIndentationOf(ownText);
        const unindentedText = ownText.map((templateString, stringIndex) =>
            PlainTextTemplate.removeIndentation(templateString, indentationLength, stringIndex === 0)
        );

        let body = unindentedText[0] ?? "";

        for (let valueIndex = 0; valueIndex < values.length; valueIndex += 1)
        {
            body += PlainTextTemplate.textOf(values[valueIndex], valueIndex, body);
            body += unindentedText[valueIndex + 1] ?? "";
        }

        return body
            .replace(PlainTextTemplate.LEADING_BLANK_LINE, "")
            .replace(PlainTextTemplate.TRAILING_BLANK_LINE, "");
    }

    /**
     * The indentation every line of the template shares, counted in
     * characters. A line holding only white space is left out, since an
     * empty line between paragraphs has no indentation to share. A line
     * that begins with a value has the indentation written before the
     * value.
     */
    private static commonIndentationOf(ownText: readonly string[]): number
    {
        // A value stands as one visible character, so a line holding
        // only a value is not taken for a blank one.
        const lines = ownText.join("x").split("\n");
        let commonLength: number | null = null;

        for (const line of lines)
        {
            if (line.trim() === "")
            {
                continue;
            }

            const indentationLength = line.length - line.trimStart().length;

            commonLength = commonLength === null ? indentationLength : Math.min(commonLength, indentationLength);
        }

        return commonLength ?? 0;
    }

    /**
     * One piece of the template's text with the shared indentation taken
     * off the start of each of its lines. A piece that follows a value
     * continues that value's line, so its own start is not a line's.
     */
    private static removeIndentation(templateString: string, indentationLength: number, startsALine: boolean): string
    {
        if (indentationLength === 0)
        {
            return templateString;
        }

        const lines = templateString.split("\n");

        return lines
            .map((line, lineIndex) =>
            {
                if (lineIndex === 0 && startsALine === false)
                {
                    return line;
                }

                const ownIndentationLength = line.length - line.trimStart().length;

                return line.slice(Math.min(indentationLength, ownIndentationLength));
            })
            .join("\n");
    }

    private static textOf(value: unknown, valueIndex: number, bodySoFar: string): string
    {
        if (typeof value === "string")
        {
            if (value.isWellFormed() === false)
            {
                throw PlainTextTemplate.refusal(valueIndex, "broken text (it holds a lone surrogate)", bodySoFar);
            }

            return value
                .replace(PlainTextTemplate.CARRIAGE_RETURN_LINE_BREAK, "\n")
                .replace(PlainTextTemplate.LINE_OR_PARAGRAPH_SEPARATOR, "\n")
                .replace(PlainTextTemplate.REMOVED_CONTROL_CHARACTER, "");
        }

        if (typeof value === "bigint" || (typeof value === "number" && Number.isFinite(value)))
        {
            return String(value);
        }

        throw PlainTextTemplate.refusal(valueIndex, PlainTextTemplate.describe(value), bodySoFar);
    }

    private static describe(value: unknown): string
    {
        if (value === null)
        {
            return "null";
        }
        else if (Array.isArray(value))
        {
            return "an array";
        }
        else if (typeof value === "number")
        {
            return "a number that is not finite";
        }
        else if (typeof value === "object" && typeof (value as { then?: unknown }).then === "function")
        {
            return "a Promise, which must be awaited first";
        }
        else if (typeof value === "function")
        {
            return "a function, which was most likely meant to be called";
        }
        else if (typeof value === "object")
        {
            return "an object";
        }

        return typeof value === "undefined" ? "undefined" : `a ${typeof value}`;
    }

    private static refusal(valueIndex: number, foundDescription: string, bodySoFar: string): InvalidPlainTextValueError
    {
        return new InvalidPlainTextValueError(
            valueIndex,
            foundDescription,
            bodySoFar.slice(-PlainTextTemplate.NEARBY_TEXT_LENGTH)
        );
    }
}

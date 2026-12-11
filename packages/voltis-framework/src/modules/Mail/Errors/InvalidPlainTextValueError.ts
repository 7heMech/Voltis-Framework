import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown by the `text` tag when a value in a plain-text body is not text
 * or a number: an object, an array, `null`, `undefined`, a boolean, a
 * function or a Promise. Each would otherwise be written as words such as
 * `[object Object]` or `undefined`, into an email that is then sent.
 *
 * `valueIndex` counts the template's values from zero, and the message
 * quotes the template text just before the value.
 */
export class InvalidPlainTextValueError extends MailError
{
    public static override readonly displayName: string = "InvalidPlainTextValueError";

    public override readonly code = "mail-invalid-plain-text-value" as const;

    public readonly valueIndex: number;

    public constructor(valueIndex: number, foundDescription: string, nearbyText: string, options?: { cause?: unknown })
    {
        super(
            `A value in a text\`…\` body is ${foundDescription}, near ${JSON.stringify(nearbyText)}. ` +
            "A value there is text or a number. Write an empty string to leave a place blank.",
            options
        );
        this.name = "InvalidPlainTextValueError";
        this.valueIndex = valueIndex;
    }
}

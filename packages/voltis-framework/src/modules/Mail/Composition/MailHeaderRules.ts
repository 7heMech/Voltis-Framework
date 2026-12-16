import { MailTextRules } from "#voltis/modules/Mail/Composition/MailTextRules";
import { InvalidMailHeaderError } from "#voltis/modules/Mail/Errors/InvalidMailHeaderError";
import type { MailHeader } from "#voltis/modules/Mail/Types/MailHeader";

/**
 * Checks the custom headers a mail asks for, such as `List-Unsubscribe`
 * or a mail provider's own header.
 *
 * A header's value is written by the application's code, not typed by a
 * visitor, so a value that could not be written as it is, is refused:
 * changing it would send a header that says something else, with nothing
 * to show for it.
 */
export class MailHeaderRules
{
    public static readonly displayName: string = "MailHeaderRules";

    private static readonly NAME_PATTERN: RegExp = /^[A-Za-z0-9-]+$/;

    /** How much of a refused header name an error repeats. */
    private static readonly MAXIMUM_QUOTED_NAME_LENGTH: number = 64;

    /**
     * The headers the framework writes itself, in lower case, each with
     * the way a mail sets it.
     */
    private static readonly FRAMEWORK_HEADERS: ReadonlyMap<string, string> = new Map<string, string>([
        ["from", "Set the sender with from()."],
        ["sender", "Set the sender with from()."],
        ["to", "Name the recipients with to()."],
        ["cc", "Name the recipients with cc()."],
        ["bcc", "Name the recipients with bcc()."],
        ["reply-to", "Set it with replyTo()."],
        ["subject", "Set it as the mail's subject."],
        ["date", "The framework writes the time the mail is sent."],
        ["message-id", "The framework gives every mail its id."],
        ["mime-version", "The framework writes the mail's structure."],
        ["content-type", "The framework writes the mail's structure."],
        ["content-transfer-encoding", "The framework writes the mail's structure."],
    ]);

    /** A mail's custom headers, each checked, in the order written. */
    public static normalise(headers: unknown): readonly MailHeader[]
    {
        if (headers === undefined || headers === null)
        {
            return [];
        }

        if (typeof headers !== "object" || Array.isArray(headers))
        {
            throw new InvalidMailHeaderError(
                "",
                "headers are an object of header names and their values, as in { \"List-Unsubscribe\": \"<…>\" }."
            );
        }

        const checkedHeaders: MailHeader[] = [];

        for (const [name, value] of Object.entries(headers))
        {
            checkedHeaders.push({ name: MailHeaderRules.checkedName(name), value: MailHeaderRules.checkedValue(name, value) });
        }

        return checkedHeaders;
    }

    private static checkedName(name: string): string
    {
        if (MailHeaderRules.NAME_PATTERN.test(name) === false)
        {
            // A refused name can hold anything, a line break included, so it
            // is repeated on one line and cut short.
            throw new InvalidMailHeaderError(
                MailTextRules.excerptForMessage(name, MailHeaderRules.MAXIMUM_QUOTED_NAME_LENGTH),
                "a header's name is letters, digits and hyphens."
            );
        }

        const ownWayToSetIt = MailHeaderRules.FRAMEWORK_HEADERS.get(name.toLowerCase());

        if (ownWayToSetIt !== undefined)
        {
            throw new InvalidMailHeaderError(name, `it is one the framework writes itself. ${ownWayToSetIt}`);
        }

        return name;
    }

    private static checkedValue(name: string, value: unknown): string
    {
        if (typeof value !== "string" || value.trim() === "")
        {
            throw new InvalidMailHeaderError(name, "its value must be text, and not empty.");
        }

        if (MailTextRules.isWellFormed(value) === false || MailTextRules.holdsControlOrLineBreak(value))
        {
            throw new InvalidMailHeaderError(
                name,
                "its value holds a line break, a control character or broken text. A line break in a header's value " +
                "would start another header."
            );
        }

        return value.trim();
    }
}

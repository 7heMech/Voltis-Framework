import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { MailAddressRules } from "@voltis/modules/Mail/Composition/MailAddressRules";
import { MailHeaderRules } from "@voltis/modules/Mail/Composition/MailHeaderRules";
import { MailTextRules } from "@voltis/modules/Mail/Composition/MailTextRules";
import { QueuedMailPayloadError } from "@voltis/modules/Mail/Errors/QueuedMailPayloadError";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { QueuedMailContent, QueuedMailData } from "@voltis/modules/Mail/Types/QueuedMailData";
import type { QueuedMailReportFacts } from "@voltis/modules/Mail/Types/QueuedMailReportFacts";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * Reads a queued mail back from the queue's row. The row is outside the
 * process, so nothing in it is trusted: every field is checked to what
 * the field can hold, and the result is built afresh from the checked
 * values, so a key `queue()` never wrote reaches nothing.
 *
 * The mail class's key is only shaped here. Whether it names a mail
 * class is decided where the class is loaded, by `MailClassGuard`.
 */
export class QueuedMailPayload
{
    public static readonly displayName: string = "QueuedMailPayload";

    // The form of the stored data, written into every queued mail's row.
    // `read()` refuses a row of any other version, so a worker never
    // builds a mail from data it could misread, such as a row a newer
    // release of the app queued while older workers were still running.
    public static readonly CURRENT_VERSION: 1 = 1;

    // A message id as the framework makes one: a UUID, an `@` and a
    // domain, inside angle brackets, as in
    // `<5f0c1c2e-1111-4222-8333-444455556666@example.com>`. It is
    // shaped like an email address, which is how a `Message-ID` header
    // is written, but it names one message, not a mailbox. The id is
    // written into that header when the mail is sent, so the pattern
    // admits no white space, line break or control character: a line
    // break in it would end the header and start another.
    private static readonly MESSAGE_ID_PATTERN: RegExp = /^<[A-Za-z0-9-]+@[^\s<>@\p{Cc}]+>$/u;

    // A class's name as its source declares it.
    private static readonly CLASS_NAME_PATTERN: RegExp = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

    /** The longest class key or mailer name read, in UTF-16 code units, far above any real one. */
    private static readonly MAXIMUM_NAME_LENGTH: number = 1024;

    public static read(payload: unknown): QueuedMailData
    {
        const stored = QueuedMailPayload.readObject(payload, "payload");

        if (stored["version"] !== QueuedMailPayload.CURRENT_VERSION)
        {
            throw new QueuedMailPayloadError("version", "is not a form this version of the framework reads.");
        }

        return {
            version: QueuedMailPayload.CURRENT_VERSION,
            messageId: QueuedMailPayload.readMessageId(stored["messageId"]),
            mailer: QueuedMailPayload.readName(stored["mailer"], "mailer"),
            mail: QueuedMailPayload.readContent(stored["mail"]),
            to: QueuedMailPayload.readAddresses(stored["to"], "to"),
            cc: QueuedMailPayload.readAddresses(stored["cc"], "cc"),
            bcc: QueuedMailPayload.readAddresses(stored["bcc"], "bcc"),
            replyTo: QueuedMailPayload.readAddresses(stored["replyTo"], "replyTo"),
            from: QueuedMailPayload.readSender(stored["from"]),
        };
    }

    /**
     * Reads only what a failed queued mail is reported with: its id, its
     * mailer, its mail class's name, its recipients and its sender. Each
     * is checked by the same rules `read()` uses. The parts a worker
     * needs to build the mail, its props, an inline mail's text and
     * headers, and the reply address, are not read, so a mail whose
     * data cannot be built from can still be reported when the facts
     * that name it can be read. An error result names the first of
     * those facts that cannot.
     *
     * The version is not checked here, on purpose. Building a mail from
     * a row of another version is refused, by `read()`. Reporting that
     * the mail failed only needs to name it, so a row a newer release
     * wrote is still reported as a failed mail rather than only logged.
     *
     * That relies on every later version keeping these five fields with
     * the meaning they have now. Renaming or moving one is safe: this
     * reader then cannot find it, and the failure is logged instead of
     * reported. Keeping a field's name but changing what it holds is
     * not: a newer row would be reported with the wrong value, such as
     * the wrong recipients, so a version that does it must make this
     * method check the version first.
     */
    public static readReportFacts(payload: unknown): Result<QueuedMailReportFacts, QueuedMailPayloadError>
    {
        try
        {
            const stored = QueuedMailPayload.readObject(payload, "payload");

            return Result.ok({
                messageId: QueuedMailPayload.readMessageId(stored["messageId"]),
                mailer: QueuedMailPayload.readName(stored["mailer"], "mailer"),
                mailClassName: QueuedMailPayload.readMailClassName(stored["mail"]),
                recipients: {
                    to: QueuedMailPayload.readAddresses(stored["to"], "to"),
                    cc: QueuedMailPayload.readAddresses(stored["cc"], "cc"),
                    bcc: QueuedMailPayload.readAddresses(stored["bcc"], "bcc"),
                },
                sender: QueuedMailPayload.readSender(stored["from"]),
            });
        }
        catch (readFailure)
        {
            if (readFailure instanceof QueuedMailPayloadError)
            {
                return Result.error(readFailure);
            }

            throw readFailure;
        }
    }

    private static readMessageId(messageId: unknown): string
    {
        if (typeof messageId !== "string" || QueuedMailPayload.MESSAGE_ID_PATTERN.test(messageId) === false)
        {
            throw new QueuedMailPayloadError("messageId", "is not a message id.");
        }

        return messageId;
    }

    private static readSender(sender: unknown): MailAddress | null
    {
        return sender === null ? null : QueuedMailPayload.readAddress(sender, "from");
    }

    /** The mail class's name a stored mail holds, or `null` for an inline mail. */
    private static readMailClassName(content: unknown): string | null
    {
        const storedMail = QueuedMailPayload.readObject(content, "mail");

        if (storedMail["kind"] === "class")
        {
            return QueuedMailPayload.readClassName(storedMail["className"]);
        }

        if (storedMail["kind"] === "inline")
        {
            return null;
        }

        throw new QueuedMailPayloadError("mail.kind", "is neither 'class' nor 'inline'.");
    }

    private static readClassName(className: unknown): string
    {
        if (typeof className !== "string" || QueuedMailPayload.CLASS_NAME_PATTERN.test(className) === false)
        {
            throw new QueuedMailPayloadError("mail.className", "is not a class's name.");
        }

        return className;
    }

    private static readContent(content: unknown): QueuedMailContent
    {
        const storedMail = QueuedMailPayload.readObject(content, "mail");

        if (storedMail["kind"] === "class")
        {
            const className = QueuedMailPayload.readClassName(storedMail["className"]);

            return {
                kind: "class",
                classKey: QueuedMailPayload.readName(storedMail["classKey"], "mail.classKey"),
                className: className,
                props: QueuedMailPayload.readObject(storedMail["props"], "mail.props"),
            };
        }

        if (storedMail["kind"] === "inline")
        {
            return {
                kind: "inline",
                subject: QueuedMailPayload.readText(storedMail["subject"], "mail.subject"),
                text: QueuedMailPayload.readText(storedMail["text"], "mail.text"),
                headers: QueuedMailPayload.readHeaders(storedMail["headers"]),
            };
        }

        throw new QueuedMailPayloadError("mail.kind", "is neither 'class' nor 'inline'.");
    }

    private static readHeaders(headers: unknown): Readonly<Record<string, string>>
    {
        try
        {
            return Object.fromEntries(
                MailHeaderRules.normalise(headers).map((header) => [header.name, header.value])
            );
        }
        catch (headerError)
        {
            throw new QueuedMailPayloadError(
                "mail.headers",
                `does not hold headers a mail can carry (${ThrownValueDescriber.messageOf(headerError)}).`,
                { cause: headerError }
            );
        }
    }

    private static readAddresses(addresses: unknown, field: string): readonly MailAddress[]
    {
        if (Array.isArray(addresses) === false)
        {
            throw new QueuedMailPayloadError(field, "is not a list of addresses.");
        }

        return (addresses as readonly unknown[]).map((address) => QueuedMailPayload.readAddress(address, field));
    }

    private static readAddress(address: unknown, field: string): MailAddress
    {
        // An address is stored as { address, name }, never as bare text.
        const storedAddress = QueuedMailPayload.readObject(address, field);

        try
        {
            return MailAddressRules.normalise(storedAddress, field);
        }
        catch (addressError)
        {
            throw new QueuedMailPayloadError(
                field,
                `holds an address a mail cannot be sent to (${ThrownValueDescriber.messageOf(addressError)}).`,
                { cause: addressError }
            );
        }
    }

    /**
     * Reads a stored value that must be an object, and hands back a copy
     * of it. Anything else, such as an array, text or `null`, is refused,
     * naming `field`. The copy holds only the keys the stored object
     * itself has, so nothing an object inherits is ever read as stored
     * data.
     */
    private static readObject(value: unknown, field: string): Readonly<Record<string, unknown>>
    {
        if (typeof value !== "object" || value === null || Array.isArray(value))
        {
            throw new QueuedMailPayloadError(field, "is not an object.");
        }

        return Object.fromEntries(Object.entries(value));
    }

    /**
     * Reads a stored value that must be a name, such as a mailer's name
     * or a class key: text that is not empty, of a sane length, on one
     * line. Anything else is refused, naming `field`.
     */
    private static readName(value: unknown, field: string): string
    {
        if (
            typeof value !== "string"
            || value === ""
            || value.length > QueuedMailPayload.MAXIMUM_NAME_LENGTH
            || MailTextRules.holdsControlOrLineBreak(value)
        )
        {
            throw new QueuedMailPayloadError(field, "is not a name.");
        }

        return value;
    }

    /**
     * Reads a stored value that must be text a mail can carry, such as a
     * subject or a body: not empty, and with no broken text. Anything
     * else is refused, naming `field`.
     */
    private static readText(value: unknown, field: string): string
    {
        if (typeof value !== "string" || value === "" || MailTextRules.isWellFormed(value) === false)
        {
            throw new QueuedMailPayloadError(field, "is not text a mail can carry.");
        }

        return value;
    }
}

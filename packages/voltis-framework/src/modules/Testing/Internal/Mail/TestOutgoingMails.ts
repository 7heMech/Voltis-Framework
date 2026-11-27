import type { OutgoingAttachment } from "@voltis/modules/Mail/Types/OutgoingAttachment";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";

/**
 * Mails in the form a driver receives them, for the suites that hand a
 * driver a mail directly, with no manager to compose one. Each is from
 * `sender@example.test` to `recipient@example.test`, with a subject and a
 * text body and nothing else, under a message id of its own, so two mails
 * a case builds are never taken for one.
 */
export class TestOutgoingMails
{
    public static readonly displayName: string = "TestOutgoingMails";

    /** The domain every test mail's message id is made on. */
    public static readonly MESSAGE_ID_DOMAIN: string = "example.test";

    /** A mail with `overrides` over the defaults. */
    public static of(overrides: Partial<OutgoingMail> = {}): OutgoingMail
    {
        return {
            messageId: TestOutgoingMails.newMessageId(),
            from: { address: "sender@example.test", name: "Sender" },
            to: [{ address: "recipient@example.test", name: null }],
            cc: [],
            bcc: [],
            replyTo: [],
            subject: "A test mail",
            html: null,
            text: "The text body of a test mail.",
            headers: [],
            attachments: [],
            ...overrides,
        };
    }

    /** A message id no other test mail has, with its angle brackets, as the `Message-ID` header carries it. */
    public static newMessageId(): string
    {
        return `<${Bun.randomUUIDv7()}@${TestOutgoingMails.MESSAGE_ID_DOMAIN}>`;
    }

    /** An ordinary attachment of `byteLength` bytes, each byte its own position modulo 256. */
    public static attachment(name: string, byteLength: number = 16): OutgoingAttachment
    {
        return {
            name: name,
            mediaType: "application/octet-stream",
            content: TestOutgoingMails.bytesOfLength(byteLength),
            contentId: null,
        };
    }

    /** An image an HTML body shows by `contentId`, as `embed()` makes one. */
    public static embeddedImage(contentId: string): OutgoingAttachment
    {
        return {
            name: "logo.png",
            mediaType: "image/png",
            content: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
            contentId: contentId,
        };
    }

    private static bytesOfLength(byteLength: number): Uint8Array
    {
        const bytes = new Uint8Array(byteLength);

        for (let position = 0; position < byteLength; position += 1)
        {
            bytes[position] = position % 256;
        }

        return bytes;
    }
}

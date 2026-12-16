import { createTransport } from "nodemailer";

import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";
import { MailTextRules } from "#voltis/modules/Mail/Composition/MailTextRules";
import type { MailDriver } from "#voltis/modules/Mail/Drivers/Contracts/MailDriver";
import { MailEncryption } from "#voltis/modules/Mail/Enums/MailEncryption";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import type { DriverReceipt } from "#voltis/modules/Mail/Types/DriverReceipt";
import type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";
import type { SmtpMailerSettings } from "#voltis/modules/Mail/Types/MailerSettings";
import type { OutgoingAttachment } from "#voltis/modules/Mail/Types/OutgoingAttachment";
import type { OutgoingMail } from "#voltis/modules/Mail/Types/OutgoingMail";

type SmtpTransport = ReturnType<typeof createTransport>;

/** One file as the SMTP library takes it. */
type SmtpAttachment = {
    readonly filename: string;
    readonly contentType: string;
    readonly content: Buffer;
    readonly cid?: string;
    readonly contentDisposition?: "inline";
};

/**
 * What the driver can be told beyond its mailer's settings. A test seam
 * only: no config file reaches it.
 */
export type SmtpMailDriverOptions = {
    /**
     * Certificate authorities to trust beside the system's own, as PEM
     * text, so a test can check a real certificate against a local mail
     * server whose certificate it made itself.
     */
    readonly trustedCertificateAuthorities?: readonly string[];
};

/**
 * Hands a mail to an SMTP server. The one file of the framework that
 * imports the SMTP library, so nothing else is written against it and a
 * driver for a mail API never meets it.
 *
 * The library is told to read no file and fetch no URL: it is handed
 * text and bytes only, so nothing in a mail can make it read from the
 * disk or the network. An attachment's content comes from the framework,
 * which reads the file itself and hands the library its bytes, so turning
 * the library's own file access off blocks no attachment. Certificates
 * are always checked: no setting turns that off.
 */
export class SmtpMailDriver implements MailDriver
{
    public static readonly displayName: string = "SmtpMailDriver";

    /**
     * The library's codes for a mail the server judged and refused: every
     * recipient, or the message itself. Any other failure says nothing
     * about the mail.
     */
    private static readonly REFUSAL_CODES: ReadonlySet<string> = new Set<string>(["EENVELOPE", "EMESSAGE"]);

    private static readonly MAXIMUM_REASON_LENGTH: number = 300;

    // Built at the first send, so an app that never sends through this
    // mailer opens nothing, and null again once closed.
    private transport: SmtpTransport | null = null;

    public constructor(
        private readonly mailerName: string,
        private readonly settings: SmtpMailerSettings,
        private readonly options: SmtpMailDriverOptions = {}
    ) {}

    public async send(mail: OutgoingMail, signal?: AbortSignal): Promise<DriverReceipt>
    {
        const transport = this.transport ?? this.openTransport();

        this.transport = transport;

        try
        {
            // No `encoding` is set on purpose. The library writes each body
            // as UTF-8, stating `charset=utf-8`, and picks its transfer
            // encoding by what it holds: `7bit` for plain ASCII,
            // `quoted-printable` for mostly Latin text and `base64` for
            // mostly non-Latin text, where it is far smaller. Setting one
            // would force it on every body.
            const sendingInfo = await transport.sendMail({
                messageId: mail.messageId,
                from: SmtpMailDriver.addressOf(mail.from),
                to: mail.to.map(SmtpMailDriver.addressOf),
                cc: mail.cc.map(SmtpMailDriver.addressOf),
                bcc: mail.bcc.map(SmtpMailDriver.addressOf),
                replyTo: mail.replyTo.map(SmtpMailDriver.addressOf),
                subject: mail.subject,
                ...(mail.text === null ? {} : { text: mail.text }),
                ...(mail.html === null ? {} : { html: mail.html }),
                headers: Object.fromEntries(mail.headers.map((header) => [header.name, header.value])),
                attachments: mail.attachments.map(SmtpMailDriver.attachmentOf),
                disableFileAccess: true,
                disableUrlAccess: true,
                ...(signal === undefined ? {} : { signal: signal }),
            });

            return {
                accepted: SmtpMailDriver.addressesOf(sendingInfo.accepted),
                rejected: SmtpMailDriver.addressesOf(sendingInfo.rejected),
                providerMessageId: null,
            };
        }
        catch (sendError)
        {
            throw this.translate(sendError);
        }
    }

    public async close(): Promise<void>
    {
        const transport = this.transport;

        this.transport = null;
        transport?.close();
    }

    private openTransport(): SmtpTransport
    {
        const hasLogin = this.settings.username !== null;
        const trustedAuthorities = this.options.trustedCertificateAuthorities;

        return createTransport({
            host: this.settings.host,
            port: this.settings.port,
            // 'tls' encrypts from the first byte. 'starttls' opens plain
            // and must upgrade before anything else is said, so a server
            // with no STARTTLS is refused. 'none' never upgrades.
            secure: this.settings.encryption === MailEncryption.Tls,
            requireTLS: this.settings.encryption === MailEncryption.StartTls,
            ignoreTLS: this.settings.encryption === MailEncryption.None,
            ...(hasLogin ? { auth: { user: this.settings.username ?? "", pass: this.settings.password ?? "" } } : {}),
            ...(trustedAuthorities === undefined ? {} : { tls: { ca: [...trustedAuthorities] } }),
            connectionTimeout: this.settings.connectTimeoutMs,
            greetingTimeout: this.settings.greetingTimeoutMs,
            socketTimeout: this.settings.idleTimeoutMs,
            pool: this.settings.isPooled,
            disableFileAccess: true,
            disableUrlAccess: true,
        });
    }

    /**
     * The module's own error for what the library threw. The library's
     * message is kept, as one line and cut short: it is the mail server's
     * own words, and holds no password, which is only ever sent to the
     * server and never echoed by it. The library's error is kept as the
     * `cause`, with its log details limited to its codes and the command
     * the server answered: its other fields list the recipients.
     */
    private translate(sendError: unknown): MailRejectedError | MailTransportError
    {
        if (sendError instanceof Error)
        {
            ErrorLogDetails.limitTo(sendError, ["code", "command", "responseCode"]);
        }

        const transportCode = SmtpMailDriver.textFieldOf(sendError, "code");
        const reason = MailTextRules.excerptForMessage(
            ThrownValueDescriber.messageOf(sendError),
            SmtpMailDriver.MAXIMUM_REASON_LENGTH
        );

        const responseCode: unknown = typeof sendError === "object" && sendError !== null
            ? Reflect.get(sendError, "responseCode")
            : undefined;
        const replyCode = typeof responseCode === "number" && Number.isSafeInteger(responseCode) ? responseCode : null;

        if (
            transportCode !== null
            && SmtpMailDriver.REFUSAL_CODES.has(transportCode)
            && SmtpMailDriver.isSessionRefusal(sendError, replyCode) === false
        )
        {
            const rejected: unknown = typeof sendError === "object" && sendError !== null
                ? Reflect.get(sendError, "rejected")
                : undefined;

            return new MailRejectedError(
                this.mailerName,
                SmtpMailDriver.addressesOf(rejected),
                replyCode,
                SmtpMailDriver.isPermanentRefusal(replyCode),
                reason,
                { cause: sendError }
            );
        }

        return new MailTransportError(this.mailerName, transportCode, reason, { cause: sendError });
    }

    /**
     * A file as the library takes it: its content, never a path. A file
     * the HTML body embeds is marked inline and given its id, so a mail
     * client shows it in the body and not in its list of attachments.
     */
    private static attachmentOf(attachment: OutgoingAttachment): SmtpAttachment
    {
        const content = Buffer.from(
            attachment.content.buffer,
            attachment.content.byteOffset,
            attachment.content.byteLength
        );

        if (attachment.contentId === null)
        {
            return { filename: attachment.name, contentType: attachment.mediaType, content: content };
        }

        return {
            filename: attachment.name,
            contentType: attachment.mediaType,
            content: content,
            cid: attachment.contentId,
            contentDisposition: "inline",
        };
    }

    private static addressOf(mailAddress: MailAddress): string | { name: string; address: string }
    {
        return mailAddress.name === null ? mailAddress.address : { name: mailAddress.name, address: mailAddress.address };
    }

    /** The addresses in one of the library's lists, which holds text or address objects. */
    private static addressesOf(addressList: unknown): readonly string[]
    {
        if (Array.isArray(addressList) === false)
        {
            return [];
        }

        const addresses: string[] = [];

        for (const listed of addressList as readonly unknown[])
        {
            if (typeof listed === "string")
            {
                addresses.push(listed);
            }
            else if (typeof listed === "object" && listed !== null)
            {
                const address: unknown = Reflect.get(listed, "address");

                if (typeof address === "string")
                {
                    addresses.push(address);
                }
            }
        }

        return addresses;
    }

    /**
     * Whether the server refused the session rather than the mail: a 530
     * reply to `MAIL FROM`, which a server gives when it wants a login, or
     * an encrypted connection, before it takes any mail (RFC 4954 and RFC
     * 3207). Like a login the server refused, it says nothing about the
     * mail, so it is a transport error, and a queued mail is tried again
     * while it has attempts.
     */
    private static isSessionRefusal(sendError: unknown, replyCode: number | null): boolean
    {
        return replyCode === 530 && SmtpMailDriver.textFieldOf(sendError, "command") === "MAIL FROM";
    }

    /**
     * Whether the server's refusal is final. A 4xx reply asks the sender
     * to try again later, and a 5xx reply says the mail will not be
     * accepted. When several recipients were refused, the library reports
     * a 4xx code if any of them was refused with one, so the mail counts
     * as refused temporarily, and sent again may reach those recipients.
     * With no reply code to read, the refusal is taken as permanent, so a
     * mail is sent again only when the server's reply asked for that.
     */
    private static isPermanentRefusal(replyCode: number | null): boolean
    {
        const isTemporary = replyCode !== null && replyCode >= 400 && replyCode < 500;

        return isTemporary === false;
    }

    private static textFieldOf(candidate: unknown, fieldName: string): string | null
    {
        if (typeof candidate !== "object" || candidate === null)
        {
            return null;
        }

        const field: unknown = Reflect.get(candidate, fieldName);

        return typeof field === "string" ? field : null;
    }
}

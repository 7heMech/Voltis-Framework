import { log } from "@voltis/modules/Logging/Helpers/log";
import type { MailDriver } from "@voltis/modules/Mail/Drivers/Contracts/MailDriver";
import type { DriverReceipt } from "@voltis/modules/Mail/Types/DriverReceipt";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";

/**
 * Writes each mail to the app's log and sends nothing. For development: a
 * fresh app needs no mail server, and a link in a mail can be followed
 * straight from the log.
 *
 * It writes both bodies whole, signed links included, so it is not for
 * production, where the module warns at boot when it is the default
 * mailer.
 */
export class LogMailDriver implements MailDriver
{
    public static readonly displayName: string = "LogMailDriver";

    public constructor(private readonly mailerName: string) {}

    public async send(mail: OutgoingMail): Promise<DriverReceipt>
    {
        log().channel("Mail").info(
            `The '${this.mailerName}' mailer wrote a mail to the log, and sent nothing: its driver is 'log'.`,
            {
                messageId: mail.messageId,
                from: LogMailDriver.describe(mail.from),
                to: mail.to.map(LogMailDriver.describe),
                cc: mail.cc.map(LogMailDriver.describe),
                bcc: mail.bcc.map(LogMailDriver.describe),
                replyTo: mail.replyTo.map(LogMailDriver.describe),
                subject: mail.subject,
                headers: mail.headers.map((header) => `${header.name}: ${header.value}`),
                text: mail.text,
                html: mail.html,
                // A file is named, never written out: its bytes have no
                // place in a log line.
                attachments: mail.attachments.map((attachment) =>
                    `${attachment.name} (${attachment.mediaType}, ${attachment.content.byteLength} bytes` +
                    `${attachment.contentId === null ? "" : `, embedded as cid:${attachment.contentId}`})`
                ),
            }
        );

        return {
            accepted: [...mail.to, ...mail.cc, ...mail.bcc].map((recipient) => recipient.address),
            rejected: [],
            providerMessageId: null,
        };
    }

    public async close(): Promise<void>
    {
        // Nothing is held: the logger is the Logging module's to close.
    }

    private static describe(mailAddress: MailAddress): string
    {
        return mailAddress.name === null ? mailAddress.address : `${mailAddress.name} <${mailAddress.address}>`;
    }
}

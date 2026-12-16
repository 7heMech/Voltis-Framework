import type { DriverReceipt } from "#voltis/modules/Mail/Types/DriverReceipt";
import type { OutgoingMail } from "#voltis/modules/Mail/Types/OutgoingMail";

/**
 * What hands a mail over: to an SMTP server, to a mail provider's API, or
 * to the app's log.
 *
 * A driver is given a mail the module has already checked and rendered,
 * and nothing above a driver knows which kind it is, so a new one is one
 * class and one branch where drivers are built.
 */
export interface MailDriver
{
    /**
     * Hand `mail` over, and report who it was accepted for. A driver
     * throws `MailRejectedError` when the mail itself, or every one of
     * its recipients, was refused, and `MailTransportError` when the mail
     * could not be handed over at all.
     *
     * `signal`, when it is given, stops a send under way when it aborts.
     */
    send(mail: OutgoingMail, signal?: AbortSignal): Promise<DriverReceipt>;

    /** Release what the driver holds, such as open connections. A driver that holds nothing does nothing. */
    close(): Promise<void>;
}

import type { MailDriver } from "#voltis/modules/Mail/Drivers/Contracts/MailDriver";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import type { DriverReceipt } from "#voltis/modules/Mail/Types/DriverReceipt";
import type { OutgoingMail } from "#voltis/modules/Mail/Types/OutgoingMail";

/** One mail the in-memory driver was handed, with the abort signal it was handed with. */
export type InMemoryHandOver = {
    readonly mail: OutgoingMail;

    /** The signal `send()` was given, or `null` when it was given none. */
    readonly signal: AbortSignal | null;
};

/**
 * A mail driver that keeps every mail it accepts in memory and sends
 * nothing, for the suites that assert on what the Mail module hands a
 * driver. It is put in place of a mailer's driver with
 * `MailManager.replaceDriver()`.
 *
 * It behaves as a mail server would in the two ways the module reacts
 * to: a recipient a case told it to refuse is reported as refused, and a
 * mail all of whose recipients are refused throws `MailRejectedError`,
 * permanent or temporary by the reply codes, as the SMTP driver does. A
 * case can also have the next send throw an error of its choosing.
 */
export class InMemoryMailDriver implements MailDriver
{
    public static readonly displayName: string = "InMemoryMailDriver";

    /** The SMTP reply code a refused recipient is reported with: mailbox unavailable. */
    public static readonly REFUSED_RECIPIENT_RESPONSE_CODE: number = 550;

    private readonly recordedHandOvers: InMemoryHandOver[] = [];

    /** Each address a case told the driver to refuse, with the reply code it is refused with. */
    private readonly refusedAddresses: Map<string, number> = new Map<string, number>();

    private failureForNextSend: { readonly error: unknown } | null = null;

    private closeCalls: number = 0;

    public constructor(private readonly mailerName: string) {}

    /** Every mail the driver accepted, in the order it was handed them. */
    public get sentMails(): readonly OutgoingMail[]
    {
        return this.recordedHandOvers.map((handOver) => handOver.mail);
    }

    /** Every mail the driver accepted, each with the signal it came with. */
    public get handOvers(): readonly InMemoryHandOver[]
    {
        return [...this.recordedHandOvers];
    }

    /** How many times `close()` was called. */
    public get timesClosed(): number
    {
        return this.closeCalls;
    }

    /**
     * Reports `address` as refused in every later send, with the reply code
     * `refusal` names: 550, a mailbox the server does not have, unless it
     * names another, such as 451 for a temporary refusal.
     */
    public refuseRecipient(address: string, refusal: { readonly responseCode?: number } = {}): void
    {
        this.refusedAddresses.set(address, refusal.responseCode ?? InMemoryMailDriver.REFUSED_RECIPIENT_RESPONSE_CODE);
    }

    /** Makes the next send throw `error` and accept nothing. The send after it behaves normally again. */
    public failNextSendWith(error: unknown): void
    {
        this.failureForNextSend = { error: error };
    }

    public async send(mail: OutgoingMail, signal?: AbortSignal): Promise<DriverReceipt>
    {
        const scheduledFailure = this.failureForNextSend;

        if (scheduledFailure !== null)
        {
            this.failureForNextSend = null;

            throw scheduledFailure.error;
        }

        const recipients = [...mail.to, ...mail.cc, ...mail.bcc].map((recipient) => recipient.address);
        const rejected = recipients.filter((address) => this.refusedAddresses.has(address));
        const accepted = recipients.filter((address) => this.refusedAddresses.has(address) === false);

        if (accepted.length === 0)
        {
            const replyCodes = rejected.map((address) => this.refusedAddresses.get(address) ?? InMemoryMailDriver.REFUSED_RECIPIENT_RESPONSE_CODE);

            // Temporary when any recipient was refused with a 4xx code, as
            // the SMTP driver judges a server's refusal.
            throw new MailRejectedError(
                this.mailerName,
                rejected,
                replyCodes[0] ?? null,
                replyCodes.some((replyCode) => replyCode >= 400 && replyCode < 500) === false,
                "every recipient was refused by the in-memory driver."
            );
        }

        this.recordedHandOvers.push({ mail: mail, signal: signal ?? null });

        return { accepted: accepted, rejected: rejected, providerMessageId: null };
    }

    public async close(): Promise<void>
    {
        this.closeCalls += 1;
    }
}

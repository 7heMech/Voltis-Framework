import { MailAddressRules } from "@voltis/modules/Mail/Composition/MailAddressRules";
import type { MailDispatcher } from "@voltis/modules/Mail/Internal/MailDispatcher";
import type { InlineMail } from "@voltis/modules/Mail/Types/InlineMail";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { MailAddressInput } from "@voltis/modules/Mail/Types/MailAddressInput";
import type { MailArguments } from "@voltis/modules/Mail/Types/MailArguments";
import type { MailClass } from "@voltis/modules/Mail/Types/MailClass";
import type { MailRecipients } from "@voltis/modules/Mail/Types/MailRecipients";
import type { SentMail } from "@voltis/modules/Mail/Types/SentMail";

/**
 * A send being addressed: what `Mail.to()` returns, to name the rest of
 * the recipients on and then send.
 *
 *   ```ts
 *   await Mail.to(user.email).cc("accounts@example.com").send(InvoiceMail, { invoiceId });
 *   ```
 *
 * Each address is checked as it is given, so a bad one is refused on the
 * line that named it. One send is one email, to everyone it names.
 *
 * Application code is given this as a type and never builds one.
 */
export class PendingMail
{
    public static readonly displayName: string = "PendingMail";

    private readonly toAddresses: MailAddress[];
    private readonly ccAddresses: MailAddress[] = [];
    private readonly bccAddresses: MailAddress[] = [];
    private replyToAddresses: readonly MailAddress[] = [];
    private sender: MailAddress | null = null;

    public constructor(
        private readonly dispatcher: MailDispatcher,
        private readonly mailerName: string,
        recipients: MailRecipients
    )
    {
        this.toAddresses = [...MailAddressRules.normaliseMany(recipients, "to")];
    }

    /** More people the mail is addressed to. */
    public to(recipients: MailRecipients): this
    {
        this.toAddresses.push(...MailAddressRules.normaliseMany(recipients, "to"));

        return this;
    }

    /** People sent a copy, whom every recipient can see. */
    public cc(recipients: MailRecipients): this
    {
        this.ccAddresses.push(...MailAddressRules.normaliseMany(recipients, "cc"));

        return this;
    }

    /** People sent a copy whom no other recipient can see. */
    public bcc(recipients: MailRecipients): this
    {
        this.bccAddresses.push(...MailAddressRules.normaliseMany(recipients, "bcc"));

        return this;
    }

    /** Who a reply goes to. Takes precedence over the mail's own `replyTo()`. */
    public replyTo(recipients: MailRecipients): this
    {
        this.replyToAddresses = MailAddressRules.normaliseMany(recipients, "replyTo");

        return this;
    }

    /** Who the mail is from. Takes precedence over the mail's own `from()` and over `config/mail.ts`. */
    public from(sender: MailAddressInput): this
    {
        this.sender = MailAddressRules.normalise(sender, "from");

        return this;
    }

    /**
     * Send the mail now, and resolve with what the mail server made of
     * it. It throws when the mail was not sent.
     *
     * A mail class is named with its props, and the framework builds it,
     * so it can be given its dependencies. A mail with no class of its
     * own is written as an object: `{ subject, text }`.
     *
     * Refused inside a database transaction, with
     * `MailInTransactionError`, since a mail that has been sent cannot be
     * taken back when the transaction rolls back.
     */
    public send<PropsType extends object>(mailClass: MailClass<PropsType>, ...mailArguments: MailArguments<PropsType>): Promise<SentMail>;
    public send(inlineMail: InlineMail): Promise<SentMail>;
    public async send(mail: unknown, props?: object): Promise<SentMail>
    {
        return await this.dispatcher.send(
            this.mailerName,
            {
                to: [...this.toAddresses],
                cc: [...this.ccAddresses],
                bcc: [...this.bccAddresses],
                replyTo: this.replyToAddresses,
                from: this.sender,
            },
            mail,
            props
        );
    }
}

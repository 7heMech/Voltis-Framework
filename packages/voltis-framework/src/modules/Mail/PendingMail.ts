import { MailAddressRules } from "#voltis/modules/Mail/Composition/MailAddressRules";
import type { MailDispatcher } from "#voltis/modules/Mail/Internal/MailDispatcher";
import type { InlineMail } from "#voltis/modules/Mail/Types/InlineMail";
import type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";
import type { MailAddressInput } from "#voltis/modules/Mail/Types/MailAddressInput";
import type { MailArguments } from "#voltis/modules/Mail/Types/MailArguments";
import type { MailClass } from "#voltis/modules/Mail/Types/MailClass";
import type { MailEnvelopeDraft } from "#voltis/modules/Mail/Types/MailEnvelopeDraft";
import type { MailPreview } from "#voltis/modules/Mail/Types/MailPreview";
import type { MailQueueArguments } from "#voltis/modules/Mail/Types/MailQueueArguments";
import type { MailQueueOptions } from "#voltis/modules/Mail/Types/MailQueueOptions";
import type { MailRecipients } from "#voltis/modules/Mail/Types/MailRecipients";
import type { SentMail } from "#voltis/modules/Mail/Types/SentMail";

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
        return await this.dispatcher.send(this.mailerName, this.envelopeDraft(), mail, props);
    }

    /**
     * Queue the mail, so a queue worker sends it and the code that
     * queues it does not wait for the mail server:
     *
     *   ```ts
     *   await Mail.to(user.email).queue(WelcomeMail, { name: user.name });
     *   await Mail.to(user.email).queue(FeatureTipMail, { userId }, { delay: Duration.ofDays(7) });
     *   ```
     *
     * The queue stores the mail class and its props, and the worker
     * builds the mail when it sends it. So the props must be plain data,
     * as a job's payload is, and a link is made when the mail is sent.
     * An inline mail can be queued when it has a text body alone.
     *
     * A queued mail gets one attempt and is never sent twice, unless the
     * call, the mail class or `config/mail.ts` asks for more.
     *
     * A queued mail exists only if every database transaction around the
     * call stands, as a queued job does, which makes this the call to
     * use inside a transaction. On a `sync` queue connection the mail is
     * sent before this resolves, and a failure throws here.
     */
    public queue<PropsType extends object>(mailClass: MailClass<PropsType>, ...queueArguments: MailQueueArguments<PropsType>): Promise<void>;
    public queue(inlineMail: InlineMail, options?: MailQueueOptions): Promise<void>;
    public async queue(mail: unknown, propsOrOptions?: object, options?: MailQueueOptions): Promise<void>
    {
        if (PendingMail.isWrittenAsInlineMail(mail))
        {
            // An inline mail has no props, so the options follow it directly.
            const inlineMailOptions = propsOrOptions;

            await this.dispatcher.queueInlineMail(this.mailerName, this.envelopeDraft(), mail, inlineMailOptions);

            return;
        }

        // A mail class is followed by its props, and then by the options.
        const props = propsOrOptions;

        await this.dispatcher.queueMailClass(this.mailerName, this.envelopeDraft(), mail, props, options);
    }

    /**
     * Whether what `queue()` was handed is an object, as an inline mail
     * is, and not a class, as a mail class is. This only decides which
     * argument holds the options. What the value really is, is checked
     * further on: a mail built with `new` is an object too, and is
     * refused there, as is anything that is neither kind of mail.
     */
    private static isWrittenAsInlineMail(mail: unknown): boolean
    {
        return typeof mail === "object" && mail !== null;
    }

    /**
     * Build the mail as `send()` would, and resolve with it in place of
     * sending it: the subject, who it is from and to, both bodies, and a
     * description of each file it would carry.
     *
     *   ```ts
     *   const preview = await Mail.to(user.email).preview(WelcomeMail, { name: user.name });
     *   ```
     *
     * It is for looking at a mail before any is sent, on a page of the
     * app's own or in a test. Nothing is sent, no event is dispatched
     * and no history row is written. A file a mail view embeds is
     * written into the previewed HTML as a `data:` address, so a browser
     * can show it; the sent email names it by a `cid:` address.
     *
     * The mail's links are built as they would be for a real send, so a
     * previewed mail can hold a signed link that works. Show a preview
     * only to someone who may see the mail itself.
     */
    public preview<PropsType extends object>(mailClass: MailClass<PropsType>, ...mailArguments: MailArguments<PropsType>): Promise<MailPreview>;
    public preview(inlineMail: InlineMail): Promise<MailPreview>;
    public async preview(mail: unknown, props?: object): Promise<MailPreview>
    {
        return await this.dispatcher.preview(this.envelopeDraft(), mail, props);
    }

    private envelopeDraft(): MailEnvelopeDraft
    {
        return {
            to: [...this.toAddresses],
            cc: [...this.ccAddresses],
            bcc: [...this.bccAddresses],
            replyTo: this.replyToAddresses,
            from: this.sender,
        };
    }
}

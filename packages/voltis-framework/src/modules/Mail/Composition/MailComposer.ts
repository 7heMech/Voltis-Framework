import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { MailAddressRules } from "@voltis/modules/Mail/Composition/MailAddressRules";
import { MailHeaderRules } from "@voltis/modules/Mail/Composition/MailHeaderRules";
import { MailTextRules } from "@voltis/modules/Mail/Composition/MailTextRules";
import { MessageIdFactory } from "@voltis/modules/Mail/Composition/MessageIdFactory";
import { MailContentProblem } from "@voltis/modules/Mail/Enums/MailContentProblem";
import { MailContentError } from "@voltis/modules/Mail/Errors/MailContentError";
import { MailHelperUnavailableError } from "@voltis/modules/Mail/Errors/MailHelperUnavailableError";
import { MailMessage } from "@voltis/modules/Mail/MailMessage";
import type { MailSettings } from "@voltis/modules/Mail/MailSettings";
import { MailLinks } from "@voltis/modules/Mail/Rendering/MailLinks";
import { MailViewRenderContext } from "@voltis/modules/Mail/Rendering/MailViewRenderContext";
import type { InlineMail } from "@voltis/modules/Mail/Types/InlineMail";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { MailEnvelopeDraft } from "@voltis/modules/Mail/Types/MailEnvelopeDraft";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import type { PlacedMailClass } from "@voltis/modules/Mail/Types/PlacedMailClass";
import { RenderableView } from "@voltis/modules/View/RenderableView";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { Template } from "@voltis/modules/View/Template";

/** What a mail says about itself, before any of it is checked. */
type MailParts = {
    readonly subject: unknown;
    readonly html: unknown;
    readonly text: unknown;
    readonly from: unknown;
    readonly replyTo: unknown;
    readonly headers: unknown;
};

/**
 * Turns a mail class with its props, or an inline mail, into the one
 * `OutgoingMail` a driver sends: every field checked by the module's
 * rules, and the HTML body rendered.
 *
 * A mail class is built here, by the container, in the scope of the code
 * that sends it, so it has its constructor dependencies and that scope's
 * request-scoped services. It is then given its props and what its link
 * helpers build links with, and its methods are awaited.
 */
export class MailComposer
{
    public static readonly displayName: string = "MailComposer";

    private static readonly INLINE_MAIL_LABEL: string = "An inline mail";

    // What link helpers build links with, read from the container at the
    // first mail and kept: the generator is a singleton of the app.
    private links: MailLinks | null = null;

    public constructor(
        private readonly serviceContainer: ServiceContainer,
        private readonly settings: MailSettings
    ) {}

    /** How a mail class is named in a message: `The mail 'WelcomeMail'`. */
    public static labelOf(className: string): string
    {
        return `The mail '${className}'`;
    }

    public static inlineLabel(): string
    {
        return MailComposer.INLINE_MAIL_LABEL;
    }

    public async composeMailClass(
        placedMailClass: PlacedMailClass,
        props: object | undefined,
        envelopeDraft: MailEnvelopeDraft
    ): Promise<OutgoingMail>
    {
        const links = await this.linksOfApplication();
        const frame = RequestScope.currentFrame();
        const mail = await this.serviceContainer.resolve(
            placedMailClass.mailClass as unknown as ServiceConstructor<MailMessage<object>>,
            frame === null ? undefined : frame.requestScopedInstanceStore
        );

        MailMessage.prepare(mail, props ?? {}, links);

        const mailParts: MailParts = {
            subject: await mail.subject(),
            html: await mail.html(),
            text: await mail.text(),
            from: await mail.from(),
            replyTo: await mail.replyTo(),
            headers: await mail.headers(),
        };

        return await this.build(mailParts, envelopeDraft, MailComposer.labelOf(placedMailClass.className), links);
    }

    public async composeInlineMail(inlineMail: InlineMail, envelopeDraft: MailEnvelopeDraft): Promise<OutgoingMail>
    {
        const candidate: unknown = inlineMail;

        if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate))
        {
            throw new MailContentError(
                MailContentProblem.InvalidInlineMail,
                MailComposer.INLINE_MAIL_LABEL,
                "send() takes a mail class with its props, or an object describing the mail, such as { subject, text }."
            );
        }

        const mailParts: MailParts = {
            subject: Reflect.get(candidate, "subject"),
            html: Reflect.get(candidate, "html") ?? null,
            text: Reflect.get(candidate, "text") ?? null,
            from: Reflect.get(candidate, "from") ?? null,
            replyTo: Reflect.get(candidate, "replyTo") ?? null,
            headers: Reflect.get(candidate, "headers"),
        };

        return await this.build(mailParts, envelopeDraft, MailComposer.INLINE_MAIL_LABEL, await this.linksOfApplication());
    }

    private async build(
        mailParts: MailParts,
        envelopeDraft: MailEnvelopeDraft,
        mailLabel: string,
        links: MailLinks
    ): Promise<OutgoingMail>
    {
        if (envelopeDraft.to.length + envelopeDraft.cc.length + envelopeDraft.bcc.length === 0)
        {
            throw new MailContentError(MailContentProblem.NoRecipient, mailLabel, "it names nobody to send it to.");
        }

        const subject = MailComposer.subjectOf(mailParts.subject, mailLabel);
        const text = MailComposer.textBodyOf(mailParts.text, mailLabel);
        const html = await this.htmlBodyOf(mailParts.html, mailLabel, links);

        if (html === null && text === null)
        {
            throw new MailContentError(
                MailContentProblem.NoBody,
                mailLabel,
                "it has no body. Give it html(), text() or both."
            );
        }

        const sender = this.senderOf(mailParts.from, envelopeDraft, mailLabel);

        return {
            // On the domain of the app's own sender when it has one, so
            // every mail of the app has its id on one domain.
            messageId: MessageIdFactory.create((this.settings.defaultSender ?? sender).address),
            from: sender,
            to: envelopeDraft.to,
            cc: envelopeDraft.cc,
            bcc: envelopeDraft.bcc,
            replyTo: envelopeDraft.replyTo.length > 0
                ? envelopeDraft.replyTo
                : MailComposer.replyToOf(mailParts.replyTo),
            subject: subject,
            html: html,
            text: text,
            headers: MailHeaderRules.normalise(mailParts.headers),
        };
    }

    private static subjectOf(subject: unknown, mailLabel: string): string
    {
        if (typeof subject !== "string")
        {
            throw new MailContentError(MailContentProblem.InvalidSubject, mailLabel, "its subject is not text.");
        }

        if (MailTextRules.isWellFormed(subject) === false)
        {
            throw new MailContentError(
                MailContentProblem.MalformedText,
                mailLabel,
                "its subject holds broken text (a lone surrogate), which cannot be sent as it is."
            );
        }

        const normalisedSubject = MailTextRules.normaliseHeaderText(subject);

        if (normalisedSubject === "")
        {
            throw new MailContentError(MailContentProblem.EmptySubject, mailLabel, "its subject is empty.");
        }

        return normalisedSubject;
    }

    private static textBodyOf(text: unknown, mailLabel: string): string | null
    {
        if (text === null)
        {
            return null;
        }

        if (typeof text !== "string" || text.trim() === "")
        {
            throw new MailContentError(
                MailContentProblem.InvalidTextBody,
                mailLabel,
                "its text body must be text, and not empty. A mail with no text body leaves text() out."
            );
        }

        if (MailTextRules.isWellFormed(text) === false)
        {
            throw new MailContentError(
                MailContentProblem.MalformedText,
                mailLabel,
                "its text body holds broken text (a lone surrogate), which cannot be sent as it is."
            );
        }

        return text;
    }

    private async htmlBodyOf(html: unknown, mailLabel: string, links: MailLinks): Promise<string | null>
    {
        if (html === null)
        {
            return null;
        }

        if (RenderableView.isRenderableView(html) === false && Template.isTemplate(html) === false)
        {
            throw new MailContentError(
                MailContentProblem.InvalidHtmlBody,
                mailLabel,
                "its HTML body must be a mail view or an html template. A mail with no HTML body leaves html() out."
            );
        }

        if (this.serviceContainer.has(ViewRenderer) === false)
        {
            throw new MailHelperUnavailableError(
                "html",
                "this app has no View module, which is what renders a mail's HTML body."
            );
        }

        const viewRenderer = await this.serviceContainer.resolve(ViewRenderer);
        // A template written in a method starts and ends with the white
        // space of its own layout, which an email has no use for.
        const renderedHtml = viewRenderer.renderWithContext(html, new MailViewRenderContext(links)).trim();

        if (MailTextRules.isWellFormed(renderedHtml) === false)
        {
            throw new MailContentError(
                MailContentProblem.MalformedText,
                mailLabel,
                "its HTML body holds broken text (a lone surrogate), which cannot be sent as it is."
            );
        }

        return renderedHtml;
    }

    /** The call's sender, else the mail's, else the one `config/mail.ts` names. */
    private senderOf(mailSender: unknown, envelopeDraft: MailEnvelopeDraft, mailLabel: string): MailAddress
    {
        if (envelopeDraft.from !== null)
        {
            return envelopeDraft.from;
        }

        if (mailSender !== null)
        {
            return MailAddressRules.normalise(mailSender, "from");
        }

        if (this.settings.defaultSender !== null)
        {
            return this.settings.defaultSender;
        }

        throw new MailContentError(
            MailContentProblem.NoSender,
            mailLabel,
            "nothing says who it is from. Set mail.from in config/mail.ts, or name a sender with from()."
        );
    }

    private static replyToOf(mailReplyTo: unknown): readonly MailAddress[]
    {
        return mailReplyTo === null ? [] : MailAddressRules.normaliseMany(mailReplyTo, "replyTo");
    }

    private async linksOfApplication(): Promise<MailLinks>
    {
        if (this.links === null)
        {
            const hasUrlGenerator = this.serviceContainer.has(UrlGenerator as unknown as ServiceConstructor<UrlGenerator>);

            this.links = new MailLinks(
                hasUrlGenerator
                    ? await this.serviceContainer.resolve(UrlGenerator as unknown as ServiceConstructor<UrlGenerator>)
                    : null
            );
        }

        return this.links;
    }
}

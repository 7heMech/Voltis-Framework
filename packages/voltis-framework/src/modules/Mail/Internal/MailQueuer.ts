import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { JobPayloadCodec } from "@voltis/modules/Job/Payload/JobPayloadCodec";
import { MailComposer } from "@voltis/modules/Mail/Composition/MailComposer";
import { UnqueueableMailReason } from "@voltis/modules/Mail/Enums/UnqueueableMailReason";
import { InvalidMailQueueOptionError } from "@voltis/modules/Mail/Errors/InvalidMailQueueOptionError";
import { MailQueueUnavailableError } from "@voltis/modules/Mail/Errors/MailQueueUnavailableError";
import { UnqueueableMailError } from "@voltis/modules/Mail/Errors/UnqueueableMailError";
import { DeliverQueuedMailJob } from "@voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailJob";
import { DeliverQueuedMailOnceJob } from "@voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailOnceJob";
import { MailQueueOptionResolver } from "@voltis/modules/Mail/Internal/MailQueueOptionResolver";
import { QueuedMailPayload } from "@voltis/modules/Mail/Internal/QueuedMailPayload";
import type { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { InlineMail } from "@voltis/modules/Mail/Types/InlineMail";
import type { MailEnvelopeDraft } from "@voltis/modules/Mail/Types/MailEnvelopeDraft";
import type { PlacedMailClass } from "@voltis/modules/Mail/Types/PlacedMailClass";
import type { QueuedMailContent, QueuedMailData } from "@voltis/modules/Mail/Types/QueuedMailData";
import type { ResolvedMailQueueOptions } from "@voltis/modules/Mail/Types/ResolvedMailQueueOptions";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";

/** What one `queue()` call asks to be queued, its mail class already checked. */
type MailToQueue = {
    readonly mailerName: string;
    readonly envelopeDraft: MailEnvelopeDraft;

    /** The mail class, or `null` for an inline mail. */
    readonly placedMailClass: PlacedMailClass | null;

    /** What the call passed as the mail: the class, or the inline mail. */
    readonly mail: unknown;

    /** The props the call passed for a mail class, or `null` when it passed none, as for an inline mail. */
    readonly props: object | null;

    readonly callOptions: unknown;
    readonly messageId: string;
    readonly mailLabel: string;
};

/**
 * Queues a mail: checks everything that can be checked where `queue()`
 * is called, writes what the queue stores, and hands it to the queue as
 * one of the framework's own jobs on a queue of the application's.
 *
 * A mistake that can be seen here is refused here, in the code that made
 * it: props the queue cannot store, an option outside its domain, an
 * inline mail the queue cannot carry. A mistake inside the mail class's
 * own methods, or in its view, shows in the worker, as a failed job.
 *
 * The queue decides the rest as it does for any job: the mail stands or
 * falls with the transactions around the call.
 */
export class MailQueuer
{
    public static readonly displayName: string = "MailQueuer";

    public constructor(
        private readonly serviceContainer: ServiceContainer,
        private readonly settings: MailSettings,
        private readonly composer: MailComposer
    ) {}

    public async queue(mailToQueue: MailToQueue): Promise<void>
    {
        if (this.serviceContainer.has(FrameworkJobQueue) === false)
        {
            throw new MailQueueUnavailableError(mailToQueue.mailLabel);
        }

        const resolvedOptions = MailQueueOptionResolver.resolve(
            mailToQueue.placedMailClass === null ? null : mailToQueue.placedMailClass.mailClass,
            mailToQueue.callOptions,
            this.settings,
            mailToQueue.mailLabel
        );
        const queuedMail = mailToQueue.placedMailClass === null
            ? await this.payloadOfInlineMail(mailToQueue)
            : MailQueuer.payloadOfMailClass(mailToQueue, mailToQueue.placedMailClass);
        const frameworkJobQueue = await this.serviceContainer.resolve(FrameworkJobQueue);

        try
        {
            await frameworkJobQueue.pushToApplicationQueue(
                resolvedOptions.runsOnce ? DeliverQueuedMailOnceJob : DeliverQueuedMailJob,
                queuedMail,
                resolvedOptions.queueOptions
            );
        }
        catch (pushFailure)
        {
            throw MailQueuer.namingTheMail(pushFailure, resolvedOptions, mailToQueue.mailLabel);
        }
    }

    /**
     * The queue refuses a connection `config/queue.ts` does not declare
     * as it looks the connection up, naming only its own delivery job.
     * That refusal is given back naming the mail and where the name came
     * from, with the queue's own error as its cause. Every other failure
     * is given back as it is. The queue's error is recognised by its
     * code, never its class, so it is recognised whichever copy of the
     * framework made it.
     */
    private static namingTheMail(
        pushFailure: unknown,
        resolvedOptions: ResolvedMailQueueOptions,
        mailLabel: string
    ): unknown
    {
        const code: unknown = typeof pushFailure === "object" && pushFailure !== null
            ? Reflect.get(pushFailure, "code")
            : undefined;

        if (code !== "queue-unknown-connection")
        {
            return pushFailure;
        }

        return new InvalidMailQueueOptionError(
            mailLabel,
            "connection",
            `${MailQueuer.originNoteOf(resolvedOptions.connectionOrigin)}names a connection config/queue.ts does not ` +
            `declare. ${ThrownValueDescriber.messageOf(pushFailure)}`,
            { cause: pushFailure }
        );
    }

    /** Where a refused connection's name came from, as a refusal says it: nothing for the call's own option. */
    private static originNoteOf(origin: ResolvedMailQueueOptions["connectionOrigin"]): string
    {
        if (origin === "class")
        {
            return "(declared on its class) ";
        }
        else if (origin === "config")
        {
            return "(set in mail.queue.connection) ";
        }

        return "";
    }

    /**
     * A mail class as the queue stores it: its key and its props. The
     * props are tried against the queue's own rules here, so a refusal
     * names the mail and not the job that carries it.
     */
    private static payloadOfMailClass(mailToQueue: MailToQueue, placedMailClass: PlacedMailClass): QueuedMailData
    {
        MailComposer.requireRecipients(mailToQueue.envelopeDraft, mailToQueue.mailLabel);

        const props = mailToQueue.props ?? {};

        try
        {
            JobPayloadCodec.encode(props);
        }
        catch (payloadRefusal)
        {
            const refusedPath: unknown = typeof payloadRefusal === "object" && payloadRefusal !== null
                ? Reflect.get(payloadRefusal, "path")
                : undefined;

            throw new UnqueueableMailError(
                mailToQueue.mailLabel,
                UnqueueableMailReason.PropsNotPlainData,
                "its props must be plain data, since the queue stores them: text, numbers, booleans, arrays, plain " +
                "objects, and the date and time types. " +
                (typeof refusedPath === "string"
                    ? `The value at ${refusedPath.replace(/^payload/, "props")} is none of these. `
                    : "") +
                "Pass an id and load the rest in the mail class, or send the mail now with send().",
                { cause: payloadRefusal }
            );
        }

        return MailQueuer.payloadWith(mailToQueue, {
            kind: "class",
            classKey: placedMailClass.classKey,
            className: placedMailClass.className,
            props: props,
        });
    }

    /**
     * An inline mail as the queue stores it: its subject, its text and
     * its headers. An HTML body and attachments cannot be stored, so an
     * inline mail that has either is refused, and so is one with no text
     * body, which would leave nothing to send. The rest is checked by
     * building the mail once here. Its sender is settled here too, since
     * nothing later could supply one.
     */
    private async payloadOfInlineMail(mailToQueue: MailToQueue): Promise<QueuedMailData>
    {
        const inlineMail = mailToQueue.mail as InlineMail;

        if ((Reflect.get(inlineMail, "html") ?? null) !== null)
        {
            throw new UnqueueableMailError(
                mailToQueue.mailLabel,
                UnqueueableMailReason.InlineHtmlBody,
                "an inline mail with an HTML body cannot be stored in the queue. Give the mail a class, which the " +
                "worker builds, or queue it with a text body alone."
            );
        }

        const attachments: unknown = Reflect.get(inlineMail, "attachments") ?? [];

        if (Array.isArray(attachments) === false || attachments.length > 0)
        {
            throw new UnqueueableMailError(
                mailToQueue.mailLabel,
                UnqueueableMailReason.InlineAttachments,
                "an inline mail's attachments cannot be stored in the queue. Give the mail a class, whose " +
                "attachments() the worker calls."
            );
        }

        const inlineText: unknown = Reflect.get(inlineMail, "text") ?? null;

        if (inlineText === null)
        {
            throw new UnqueueableMailError(
                mailToQueue.mailLabel,
                UnqueueableMailReason.InlineNoTextBody,
                "an inline mail is stored in the queue as its subject and its text, and this one has no text body. " +
                "Give it a text body."
            );
        }

        const textBody = MailComposer.checkedTextBody(inlineText, mailToQueue.mailLabel);
        const checkedMail = await this.composer.composeInlineMail(
            inlineMail,
            mailToQueue.envelopeDraft,
            mailToQueue.messageId
        );

        return {
            version: QueuedMailPayload.CURRENT_VERSION,
            messageId: mailToQueue.messageId,
            mailer: mailToQueue.mailerName,
            mail: {
                kind: "inline",
                subject: checkedMail.subject,
                text: textBody,
                headers: Object.fromEntries(checkedMail.headers.map((header) => [header.name, header.value])),
            },
            to: checkedMail.to,
            cc: checkedMail.cc,
            bcc: checkedMail.bcc,
            replyTo: checkedMail.replyTo,
            from: checkedMail.from,
        };
    }

    private static payloadWith(mailToQueue: MailToQueue, content: QueuedMailContent): QueuedMailData
    {
        return {
            version: QueuedMailPayload.CURRENT_VERSION,
            messageId: mailToQueue.messageId,
            mailer: mailToQueue.mailerName,
            mail: content,
            to: mailToQueue.envelopeDraft.to,
            cc: mailToQueue.envelopeDraft.cc,
            bcc: mailToQueue.envelopeDraft.bcc,
            replyTo: mailToQueue.envelopeDraft.replyTo,
            from: mailToQueue.envelopeDraft.from,
        };
    }
}

import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { MailComposer } from "@voltis/modules/Mail/Composition/MailComposer";
import { MailPreviewBuilder } from "@voltis/modules/Mail/Composition/MailPreviewBuilder";
import { MessageIdFactory } from "@voltis/modules/Mail/Composition/MessageIdFactory";
import type { MailDriver } from "@voltis/modules/Mail/Drivers/Contracts/MailDriver";
import { MailDriverFactory } from "@voltis/modules/Mail/Drivers/MailDriverFactory";
import { InvalidMailClassReason } from "@voltis/modules/Mail/Enums/InvalidMailClassReason";
import { InvalidMailClassError } from "@voltis/modules/Mail/Errors/InvalidMailClassError";
import { MailClosedError } from "@voltis/modules/Mail/Errors/MailClosedError";
import type { QueuedMailPayloadError } from "@voltis/modules/Mail/Errors/QueuedMailPayloadError";
import { UnknownMailerError } from "@voltis/modules/Mail/Errors/UnknownMailerError";
import type { MailOutcomeReporter } from "@voltis/modules/Mail/Internal/MailOutcomeReporter";
import { MailQueuer } from "@voltis/modules/Mail/Internal/MailQueuer";
import { MailSendGuard } from "@voltis/modules/Mail/Internal/MailSendGuard";
import { QueuedMailPayload } from "@voltis/modules/Mail/Internal/QueuedMailPayload";
import { MailClassGuard } from "@voltis/modules/Mail/MailClassGuard";
import { MailProtocol } from "@voltis/modules/Mail/MailProtocol";
import type { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { InlineMail } from "@voltis/modules/Mail/Types/InlineMail";
import type { MailEnvelopeDraft } from "@voltis/modules/Mail/Types/MailEnvelopeDraft";
import type { MailOutcome } from "@voltis/modules/Mail/Types/MailOutcome";
import type { MailPreview } from "@voltis/modules/Mail/Types/MailPreview";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import type { PlacedMailClass } from "@voltis/modules/Mail/Types/PlacedMailClass";
import type { QueuedMailAttempt } from "@voltis/modules/Mail/Types/QueuedMailAttempt";
import type { QueuedMailData } from "@voltis/modules/Mail/Types/QueuedMailData";
import type { SentMail } from "@voltis/modules/Mail/Types/SentMail";

/** What a call passed as its mail, identified: a mail class the guard has passed, or an inline mail. */
type IdentifiedMail = {
    /** The mail class, or `null` for an inline mail. */
    readonly placedMailClass: PlacedMailClass | null;

    /** How the mail is named in a message. */
    readonly mailLabel: string;
};

/**
 * Carries a mail through, in the order that keeps a refusal clean: every
 * check that can refuse the call comes first, then the mail is built,
 * then it is handed to its mailer's driver, then what became of it is
 * reported.
 *
 * It serves the three ways a mail moves: `send()`, which does all of
 * that now; `queue()`, which checks the mail and hands it to the queue;
 * and a queued mail's delivery, which a queue worker runs later.
 *
 * It also owns the drivers, each built the first time its mailer sends
 * and closed when the application shuts down.
 */
export class MailDispatcher
{
    public static readonly displayName: string = "MailDispatcher";

    /** How many attempts a `send()` has: it is tried once, and never retried. */
    private static readonly ONE_ATTEMPT: number = 1;

    private readonly composer: MailComposer;
    private readonly sendGuard: MailSendGuard;
    private readonly queuer: MailQueuer;
    private readonly drivers: Map<string, MailDriver> = new Map<string, MailDriver>();
    private isClosed: boolean = false;

    public constructor(
        private readonly serviceContainer: ServiceContainer,
        private readonly settings: MailSettings,
        private readonly outcomeReporter: MailOutcomeReporter
    )
    {
        this.composer = new MailComposer(serviceContainer, settings);
        this.sendGuard = new MailSendGuard(serviceContainer);
        this.queuer = new MailQueuer(serviceContainer, settings, this.composer);
    }

    /** Refuses a mailer's name `config/mail.ts` does not declare. */
    public requireDeclaredMailer(mailerName: string): void
    {
        if (this.settings.mailers.has(mailerName) === false)
        {
            throw new UnknownMailerError(mailerName, this.settings.mailerNames());
        }
    }

    /**
     * Send a mail now through `mailerName`. `mail` is a mail class, whose
     * props follow it, or an inline mail.
     *
     * A call that is refused, before the mail is built, reports nothing.
     * Once the mail is being built, its outcome is reported whichever
     * way it goes: a mail that cannot be built and one the mailer could
     * not send are both failed mails.
     */
    public async send(
        mailerName: string,
        envelopeDraft: MailEnvelopeDraft,
        mail: unknown,
        props: object | undefined
    ): Promise<SentMail>
    {
        const identifiedMail = await this.identifyMail(mail);

        this.requireOpen(identifiedMail.mailLabel);
        this.sendGuard.requireLiveScope(identifiedMail.mailLabel, "send");
        await this.sendGuard.requireNoTransaction(identifiedMail.mailLabel);

        const messageId = MessageIdFactory.create(this.settings, envelopeDraft);
        const unbuiltOutcome: MailOutcome = {
            messageId: messageId,
            mailerName: mailerName,
            mailClassName: identifiedMail.placedMailClass === null ? null : identifiedMail.placedMailClass.className,
            recipients: { to: envelopeDraft.to, cc: envelopeDraft.cc, bcc: envelopeDraft.bcc },
            subject: null,
            sender: envelopeDraft.from,
            attempts: MailDispatcher.ONE_ATTEMPT,
        };
        
        let outgoingMail: OutgoingMail;

        try
        {
            outgoingMail = identifiedMail.placedMailClass === null
                ? await this.composer.composeInlineMail(mail as InlineMail, envelopeDraft, messageId)
                : await this.composer.composeMailClass(identifiedMail.placedMailClass, props, envelopeDraft, messageId);
        }
        catch (compositionFailure)
        {
            await this.outcomeReporter.reportFailed(unbuiltOutcome, compositionFailure);

            throw compositionFailure;
        }

        try
        {
            return await this.handToMailer(mailerName, outgoingMail, unbuiltOutcome.mailClassName, null);
        }
        catch (sendFailure)
        {
            await this.outcomeReporter.reportFailed(
                { ...unbuiltOutcome, subject: outgoingMail.subject, sender: outgoingMail.from },
                sendFailure
            );

            throw sendFailure;
        }
    }

    /**
     * Build a mail as `send()` would, and hand it back in place of
     * sending it. Nothing leaves the process, so nothing is reported:
     * no event is dispatched and no history row is written. A mail that
     * cannot be built throws as it would from `send()`.
     *
     * It is allowed inside a database transaction, since there is
     * nothing a rollback could fail to take back. It is refused once
     * the module has closed, as a send is: the services the mail class
     * is built from may be shutting down too.
     */
    public async preview(
        envelopeDraft: MailEnvelopeDraft,
        mail: unknown,
        props: object | undefined
    ): Promise<MailPreview>
    {
        const identifiedMail = await this.identifyMail(mail);

        this.requireOpen(identifiedMail.mailLabel);
        this.sendGuard.requireLiveScope(identifiedMail.mailLabel, "preview");

        // A built mail carries an id. A preview is of no mail that will
        // exist, so the id made here is not part of what is handed back.
        const messageId = MessageIdFactory.create(this.settings, envelopeDraft);
        const outgoingMail = identifiedMail.placedMailClass === null
            ? await this.composer.composeInlineMail(mail as InlineMail, envelopeDraft, messageId)
            : await this.composer.composeMailClass(identifiedMail.placedMailClass, props, envelopeDraft, messageId);

        return MailPreviewBuilder.previewOf(outgoingMail);
    }

    /**
     * Queue a mail class, with the props the call passed for it, to be
     * sent later through `mailerName` by a queue worker.
     */
    public async queueMailClass(
        mailerName: string,
        envelopeDraft: MailEnvelopeDraft,
        mailClass: unknown,
        props: object | undefined,
        callOptions: unknown
    ): Promise<void>
    {
        await this.queueMail(mailerName, envelopeDraft, mailClass, props ?? null, callOptions);
    }

    /**
     * Queue an inline mail, which has no props, to be sent later through
     * `mailerName` by a queue worker.
     */
    public async queueInlineMail(
        mailerName: string,
        envelopeDraft: MailEnvelopeDraft,
        inlineMail: unknown,
        callOptions: unknown
    ): Promise<void>
    {
        await this.queueMail(mailerName, envelopeDraft, inlineMail, null, callOptions);
    }

    /**
     * Queue a mail of either kind. Everything that can be checked here
     * is, so a mistake shows in the code that made it. Whether the mail
     * is then stored now, at a COMMIT, or dropped by a rollback is the
     * queue's to decide, as it is for any job. `props` is `null` when
     * the call passed none, which is always so for an inline mail.
     */
    private async queueMail(
        mailerName: string,
        envelopeDraft: MailEnvelopeDraft,
        mail: unknown,
        props: object | null,
        callOptions: unknown
    ): Promise<void>
    {
        const identifiedMail = await this.identifyMail(mail);

        this.requireOpen(identifiedMail.mailLabel);
        this.sendGuard.requireLiveScope(identifiedMail.mailLabel, "queueing");

        await this.queuer.queue({
            mailerName: mailerName,
            envelopeDraft: envelopeDraft,
            placedMailClass: identifiedMail.placedMailClass,
            mail: mail,
            props: props,
            callOptions: callOptions,
            messageId: MessageIdFactory.create(this.settings, envelopeDraft),
            mailLabel: identifiedMail.mailLabel,
        });
    }

    /**
     * Build and send a mail a queue worker read from the queue. It runs
     * inside a delivery job's attempt, so the mail class is built in the
     * attempt's own scope, and the attempt's signal stops a send that
     * runs past its time.
     *
     * `payload` comes from a stored row, so it is read as untrusted: each
     * field checked, and the class its key names passed by
     * `MailClassGuard` before it is built. A failure here is thrown to
     * the job runtime, which retries the mail while it has attempts.
     * Nothing is reported as failed here: the job's `failed()` hook does
     * that, once, when the mail will not be tried again.
     */
    public async deliverQueuedMail(payload: unknown, attempt: QueuedMailAttempt): Promise<void>
    {
        const queuedMail = QueuedMailPayload.read(payload);
        const mailLabel = MailDispatcher.labelOfQueuedMail(queuedMail);

        this.requireOpen(mailLabel);
        this.requireDeclaredMailer(queuedMail.mailer);

        const envelopeDraft: MailEnvelopeDraft = {
            to: queuedMail.to,
            cc: queuedMail.cc,
            bcc: queuedMail.bcc,
            replyTo: queuedMail.replyTo,
            from: queuedMail.from,
        };
        const outgoingMail = queuedMail.mail.kind === "inline"
            ? await this.composer.composeInlineMail(
                { subject: queuedMail.mail.subject, text: queuedMail.mail.text, headers: queuedMail.mail.headers },
                envelopeDraft,
                queuedMail.messageId
            )
            : await this.composer.composeMailClass(
                await this.loadQueuedMailClass(queuedMail.mail.classKey, queuedMail.mail.className),
                queuedMail.mail.props,
                envelopeDraft,
                queuedMail.messageId
            );

        await this.handToMailer(
            queuedMail.mailer,
            outgoingMail,
            queuedMail.mail.kind === "class" ? queuedMail.mail.className : null,
            attempt
        );
    }

    /**
     * Report a queued mail that will not be tried again. It is called
     * from the delivery job's `failed()` hook, which holds only what was
     * queued, so the report has the mail class's name and no subject,
     * and a sender only when the call that queued the mail named one.
     * `attemptNumber` is the last attempt the mail had, and `jobId` the
     * job that carried it.
     *
     * The report reads only the facts it carries, so a mail whose stored
     * data could not be built from is still reported when those facts
     * can be read. When one of them cannot, no event can name the mail:
     * the failure is logged as an error instead, naming the job, whose
     * row stays in the failed jobs table, and nothing is thrown, so the
     * failure is logged once.
     */
    public async reportQueuedMailFailure(
        payload: unknown,
        failure: unknown,
        attemptNumber: number,
        jobId: string
    ): Promise<void>
    {
        const reportFacts = QueuedMailPayload.readReportFacts(payload);

        if (reportFacts.ok === false)
        {
            MailDispatcher.logUnreportableFailure(reportFacts.error, failure, jobId);

            return;
        }

        await this.outcomeReporter.reportFailed(
            {
                messageId: reportFacts.value.messageId,
                mailerName: reportFacts.value.mailer,
                mailClassName: reportFacts.value.mailClassName,
                recipients: reportFacts.value.recipients,
                subject: null,
                sender: reportFacts.value.sender,
                attempts: attemptNumber,
            },
            failure
        );
    }

    /**
     * Replaces the driver a mailer sends through. A test seam: the
     * framework's own tests give a mailer a driver that keeps mail in
     * memory. The driver it replaces, if one was built, is closed.
     */
    public async replaceDriver(mailerName: string, driver: MailDriver): Promise<void>
    {
        this.requireDeclaredMailer(mailerName);

        const replacedDriver = this.drivers.get(mailerName);

        this.drivers.set(mailerName, driver);
        await replacedDriver?.close();
    }

    /**
     * Closes every driver that was built, after which a send, a queueing
     * and a preview are refused.
     * A driver that fails to close does not stop the others closing: the
     * first failure is thrown once all have been tried.
     */
    public async close(): Promise<void>
    {
        this.isClosed = true;

        const builtDrivers = [...this.drivers.values()];
        let firstFailure: { readonly error: unknown } | null = null;

        this.drivers.clear();

        for (const driver of builtDrivers)
        {
            try
            {
                await driver.close();
            }
            catch (closeError)
            {
                firstFailure ??= { error: closeError };
            }
        }

        if (firstFailure !== null)
        {
            throw firstFailure.error;
        }
    }

    /**
     * Works out what a call passed as its mail: a mail class, which the
     * guard then checks, or an inline mail. Done before anything else,
     * so an instance or a stray value is named as what it is, and a mail
     * class is named in each refusal that follows.
     */
    private async identifyMail(mail: unknown): Promise<IdentifiedMail>
    {
        const isInlineMail = MailProtocol.isMailClass(mail) === false && MailProtocol.isMailInstance(mail) === false
            && typeof mail === "object" && mail !== null;

        if (isInlineMail)
        {
            return { placedMailClass: null, mailLabel: MailComposer.inlineLabel() };
        }

        const placedMailClass = await MailClassGuard.requireSendable(this.serviceContainer, mail);

        return { placedMailClass: placedMailClass, mailLabel: MailComposer.labelOf(placedMailClass.className) };
    }

    private requireOpen(mailLabel: string): void
    {
        if (this.isClosed)
        {
            throw new MailClosedError(mailLabel);
        }
    }

    /**
     * Hand a built mail to its mailer's driver, and report it as sent
     * once the driver has taken it. A mail some of whose recipients were
     * refused was still sent to the others, so it is a sent mail, with a
     * warning. `attempt` is the queued mail's attempt, or `null` for a
     * `send()`, which has one attempt and no signal to stop it.
     */
    private async handToMailer(
        mailerName: string,
        outgoingMail: OutgoingMail,
        mailClassName: string | null,
        attempt: QueuedMailAttempt | null
    ): Promise<SentMail>
    {
        const driver = this.driverOf(mailerName);
        const receipt = attempt === null
            ? await driver.send(outgoingMail)
            : await driver.send(outgoingMail, attempt.signal);

        if (receipt.rejected.length > 0)
        {
            MailDispatcher.warnOfRefusedRecipients(mailerName, outgoingMail, receipt.rejected);
        }

        await this.outcomeReporter.reportSent({
            messageId: outgoingMail.messageId,
            mailerName: mailerName,
            mailClassName: mailClassName,
            recipients: { to: outgoingMail.to, cc: outgoingMail.cc, bcc: outgoingMail.bcc },
            subject: outgoingMail.subject,
            sender: outgoingMail.from,
            attempts: attempt === null ? MailDispatcher.ONE_ATTEMPT : attempt.number,
        });

        return {
            messageId: outgoingMail.messageId,
            accepted: receipt.accepted,
            rejected: receipt.rejected,
            providerMessageId: receipt.providerMessageId,
        };
    }

    /**
     * The mail class a stored key names, passed by the same guard a
     * `queue()` call passes, since the key comes from a row. A key that
     * loads nothing, or loads a class placed under another key, is
     * refused: the row would then build no class, or a class other than
     * the one it names.
     */
    private async loadQueuedMailClass(classKey: string, className: string): Promise<PlacedMailClass>
    {
        let loadedClass: unknown;

        try
        {
            loadedClass = await this.serviceContainer.loadConstructorByClassKey(classKey);
        }
        catch (loadFailure)
        {
            throw new InvalidMailClassError(className, InvalidMailClassReason.NoLongerFound, { cause: loadFailure });
        }

        const placedMailClass = await MailClassGuard.requireSendable(this.serviceContainer, loadedClass);

        if (placedMailClass.classKey !== classKey)
        {
            throw new InvalidMailClassError(className, InvalidMailClassReason.NoLongerFound);
        }

        return placedMailClass;
    }

    private static labelOfQueuedMail(queuedMail: QueuedMailData): string
    {
        return queuedMail.mail.kind === "class"
            ? MailComposer.labelOf(queuedMail.mail.className)
            : MailComposer.inlineLabel();
    }

    private driverOf(mailerName: string): MailDriver
    {
        const builtDriver = this.drivers.get(mailerName);

        if (builtDriver !== undefined)
        {
            return builtDriver;
        }

        const mailerSettings = this.settings.mailers.get(mailerName);

        if (mailerSettings === undefined)
        {
            throw new UnknownMailerError(mailerName, this.settings.mailerNames());
        }

        const driver = MailDriverFactory.create(mailerName, mailerSettings);

        this.drivers.set(mailerName, driver);

        return driver;
    }

    private static logUnreportableFailure(readFailure: QueuedMailPayloadError, failure: unknown, jobId: string): void
    {
        log().channel("Mail").error(
            "A queued mail will not be sent, and cannot be reported as a failed mail: its stored data does not " +
            "say which mail it was, so no MailFailedEvent is dispatched and no history row is written. The job " +
            "stays in the failed jobs table.",
            {
                jobId: jobId,
                unreadableField: readFailure.field,
                problem: readFailure.message,
                error: ThrownValueDescriber.messageOf(failure),
            }
        );
    }

    private static warnOfRefusedRecipients(mailerName: string, outgoingMail: OutgoingMail, rejected: readonly string[]): void
    {
        log().channel("Mail").warn(
            "A mail was sent, but the mail server refused some of its recipients. The others were sent it.",
            {
                messageId: outgoingMail.messageId,
                mailer: mailerName,
                refusedRecipients: rejected,
            }
        );
    }
}

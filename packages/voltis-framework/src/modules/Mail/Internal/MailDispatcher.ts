import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { MailComposer } from "@voltis/modules/Mail/Composition/MailComposer";
import type { MailDriver } from "@voltis/modules/Mail/Drivers/Contracts/MailDriver";
import { MailDriverFactory } from "@voltis/modules/Mail/Drivers/MailDriverFactory";
import { MailClosedError } from "@voltis/modules/Mail/Errors/MailClosedError";
import { UnknownMailerError } from "@voltis/modules/Mail/Errors/UnknownMailerError";
import { MailSendGuard } from "@voltis/modules/Mail/Internal/MailSendGuard";
import { MailClassGuard } from "@voltis/modules/Mail/MailClassGuard";
import { MailProtocol } from "@voltis/modules/Mail/MailProtocol";
import type { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { InlineMail } from "@voltis/modules/Mail/Types/InlineMail";
import type { MailEnvelopeDraft } from "@voltis/modules/Mail/Types/MailEnvelopeDraft";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import type { SentMail } from "@voltis/modules/Mail/Types/SentMail";

/**
 * Carries one send through, in the order that keeps a refusal clean:
 * every check that can refuse the send comes first, then the mail is
 * built, then it is handed to its mailer's driver.
 *
 * It also owns the drivers, each built the first time its mailer sends
 * and closed when the application shuts down.
 */
export class MailDispatcher
{
    public static readonly displayName: string = "MailDispatcher";

    private readonly composer: MailComposer;
    private readonly sendGuard: MailSendGuard;
    private readonly drivers: Map<string, MailDriver> = new Map<string, MailDriver>();
    private isClosed: boolean = false;

    public constructor(
        private readonly serviceContainer: ServiceContainer,
        private readonly settings: MailSettings
    )
    {
        this.composer = new MailComposer(serviceContainer, settings);
        this.sendGuard = new MailSendGuard(serviceContainer);
    }

    /** Refuses a mailer's name `config/mail.ts` does not declare. */
    public requireMailer(mailerName: string): void
    {
        if (this.settings.mailers.has(mailerName) === false)
        {
            throw new UnknownMailerError(mailerName, this.settings.mailerNames());
        }
    }

    /**
     * Send a mail now through `mailerName`. `mail` is a mail class, whose
     * props follow it, or an inline mail.
     */
    public async send(
        mailerName: string,
        envelopeDraft: MailEnvelopeDraft,
        mail: unknown,
        props: object | undefined
    ): Promise<SentMail>
    {
        const isInlineMail = MailProtocol.isMailClass(mail) === false && MailProtocol.isMailInstance(mail) === false
            && typeof mail === "object" && mail !== null;
        // Read before anything else, so an instance or a stray value is
        // named as what it is, and a mail class is named in each refusal.
        const placedMailClass = isInlineMail
            ? null
            : await MailClassGuard.requireSendable(this.serviceContainer, mail);
        const mailLabel = placedMailClass === null
            ? MailComposer.inlineLabel()
            : MailComposer.labelOf(placedMailClass.className);

        if (this.isClosed)
        {
            throw new MailClosedError(mailLabel);
        }

        this.sendGuard.requireLiveScope(mailLabel);
        await this.sendGuard.requireNoTransaction(mailLabel);

        const outgoingMail = placedMailClass === null
            ? await this.composer.composeInlineMail(mail as InlineMail, envelopeDraft)
            : await this.composer.composeMailClass(placedMailClass, props, envelopeDraft);
        const receipt = await this.driverOf(mailerName).send(outgoingMail);

        if (receipt.rejected.length > 0)
        {
            MailDispatcher.warnOfRefusedRecipients(mailerName, outgoingMail, receipt.rejected);
        }

        return {
            messageId: outgoingMail.messageId,
            accepted: receipt.accepted,
            rejected: receipt.rejected,
            providerMessageId: receipt.providerMessageId,
        };
    }

    /**
     * Replaces the driver a mailer sends through. A test seam: the
     * framework's own tests give a mailer a driver that keeps mail in
     * memory. The driver it replaces, if one was built, is closed.
     */
    public async replaceDriver(mailerName: string, driver: MailDriver): Promise<void>
    {
        this.requireMailer(mailerName);

        const replacedDriver = this.drivers.get(mailerName);

        this.drivers.set(mailerName, driver);
        await replacedDriver?.close();
    }

    /**
     * Closes every driver that was built, after which a send is refused.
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

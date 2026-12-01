import type { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { MailClassGuard } from "@voltis/modules/Mail/MailClassGuard";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";

/**
 * Checks, as the HTTP server starts, that the auth emails the app
 * named mail classes for can be sent: a mistake here would otherwise
 * be found by the first person who asks for a reset link, and a failed
 * reset email is not reported to them.
 */
export class AuthMailReadiness
{
    public static readonly displayName: string = "AuthMailReadiness";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly container: ServiceContainer,
        private readonly settings: AuthSettings,
        private readonly applicationUrl: string | null,
        private readonly hasDefaultMailSender: boolean,
        private readonly isProductionEnvironment: boolean
    ) {}

    /**
     * Stops the server from starting when a mail class the app named
     * for an auth email is one the container could not build, or when a
     * mailed link could not be built because `app.url` is empty. Warns
     * when the app's mail has no default sender, and, in production,
     * when a reset link or a magic link is not sent by a queue worker.
     */
    public checkBeforeServing(): void
    {
        const mailClasses = this.configuredAuth.mailClasses;

        // An app that sends no auth email names no mail class, which is allowed, so there is nothing to check.
        if (mailClasses.size === 0)
        {
            return;
        }

        for (const mailClass of mailClasses.values())
        {
            MailClassGuard.requirePlaced(this.container, mailClass);
        }

        const sendsLinks = [...mailClasses.keys()].some((mailKind) => mailKind !== AuthMailKind.EmailVerification);

        if (sendsLinks && this.applicationUrl === "")
        {
            throw new AuthConfigInvalidError(
                "app.url",
                "is empty, and this app sends auth emails whose links are full addresses built on it. Set APP_URL to " +
                "the address the app is reached at."
            );
        }

        if (this.hasDefaultMailSender === false)
        {
            log().channel("Auth").warn(
                "This app sends auth emails, and config/mail.ts names no default sender in mail.from. An auth email " +
                "whose mail class has no from() of its own cannot be sent. Set MAIL_FROM_ADDRESS."
            );
        }

        if (this.isProductionEnvironment && (mailClasses.has(AuthMailKind.PasswordReset) || mailClasses.has(AuthMailKind.MagicLink)))
        {
            this.warnWhenMailIsSentInsideTheRequest();
        }
    }

    /**
     * A request for a reset link or a magic link answers the same for
     * every address, but when its email is sent inside the request,
     * only an address with an account waits for the mail server. The
     * time the answer takes then says which addresses have accounts.
     */
    private warnWhenMailIsSentInsideTheRequest(): void
    {
        const reasonSentInsideRequest = this.reasonMailIsSentInsideTheRequest();

        if (reasonSentInsideRequest !== null)
        {
            log().channel("Auth").warn(
                `Auth emails are sent inside the request that asks for one: ${reasonSentInsideRequest} A request for a ` +
                "reset link or a magic link then takes longer for an address that has an account, since only that " +
                "request waits for the mail server, and the time it takes can tell someone which addresses have " +
                "accounts. Send auth mail through a queue connection that has the database driver, with a queue " +
                "worker running."
            );
        }
    }

    private reasonMailIsSentInsideTheRequest(): string | null
    {
        if (this.settings.isMailQueued === false)
        {
            return "auth.mail.queued is false.";
        }

        if (config.has("queue.connections") === false)
        {
            return null;
        }

        const queueConfig = config.getOrFail<QueueConfigShape>("queue");
        const queueConnectionName = this.settings.mailQueueConnectionName ?? queueConfig.default;

        return queueConfig.connections[queueConnectionName]?.driver === "sync"
            ? `auth mail is queued on the queue connection '${queueConnectionName}', whose driver is 'sync', so each job runs inside the call that queues it.`
            : null;
    }
}

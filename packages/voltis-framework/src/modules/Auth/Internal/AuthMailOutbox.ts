import type { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import type { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import type { AuthMailSendOutcome } from "@voltis/modules/Auth/Enums/AuthMailSendOutcome";
import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthMailNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { SendAuthMailJob } from "@voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import type { AuthMailSender } from "@voltis/modules/Auth/Internal/AuthMailSender";
import type { AuthTransactionGate } from "@voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { AuthMailProtocol } from "@voltis/modules/Auth/Mail/AuthMailProtocol";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * Where a call that asks for an auth email hands it on: to the queue,
 * as the framework's own job, when `auth.mail.queued` is on, and to the
 * sender itself, inside the call, when it is off.
 *
 * - **Queued, the job carries which email and the user's id.** It
 *   follows the queue's own contract inside a database transaction: it
 *   joins the transaction or waits for its COMMIT, and a rollback drops
 *   it. On a `sync` connection the job runs inside the call.
 * - **Not queued, the email is sent inside the call,** which is refused
 *   inside a database transaction, since a sent email cannot be taken
 *   back by a rollback.
 */
export class AuthMailOutbox
{
    public static readonly displayName: string = "AuthMailOutbox";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly transactionGate: AuthTransactionGate,
        private readonly sender: AuthMailSender,
        private readonly container: ServiceContainer,
        private readonly settings: AuthSettings
    ) {}

    /**
     * Refuses `call` when its email could not be sent from where the
     * call is made: the app named no mail class for it, or the email
     * would be sent inside a database transaction. A caller asks this
     * before it looks any address up, so a refusal never says whether
     * an address has an account.
     */
    public async requireSendable(call: string, mailKind: AuthMailKind): Promise<void>
    {
        if (this.configuredAuth.mailClassFor(mailKind) === null)
        {
            throw new AuthMailNotConfiguredError(
                call,
                mailKind,
                AuthMailProtocol.declarationKeyOf(mailKind),
                AuthMailProtocol.baseClassNameOf(mailKind)
            );
        }

        if (this.settings.isMailQueued === false)
        {
            await this.transactionGate.requireOutsideTransactionForDirectMail(call);
        }
    }

    /**
     * Hands one email on, and answers what the sender did with it, or
     * `queued` when a job now holds it. A failure to queue it, or to
     * send it, is thrown.
     */
    public async handOver(mailKind: AuthMailKind, userId: SessionUserId): Promise<AuthMailSendOutcome | "queued">
    {
        if (this.settings.isMailQueued === false)
        {
            return await this.sender.send(mailKind, userId);
        }

        if (this.container.has(FrameworkJobQueue) === false)
        {
            throw new AuthConfigInvalidError(
                "auth.mail.queued",
                "is true, and this app has not registered the Queue module, so there is no queue to send auth mail " +
                "through. Set it to false to send each auth email inside the call that asks for it."
            );
        }

        await (await this.container.resolve(FrameworkJobQueue)).pushToApplicationQueue(
            SendAuthMailJob,
            { kind: mailKind, userId: userId },
            {
                ...(this.settings.mailQueueConnectionName === null ? {} : { connection: this.settings.mailQueueConnectionName }),
                ...(this.settings.mailQueueName === null ? {} : { queue: this.settings.mailQueueName }),
            }
        );

        return "queued";
    }

    /**
     * Hands one email on for a call whose answer must be the same for
     * every address. A failure to queue or send it is logged, with the
     * user's id and never their address, and is not thrown: thrown, it
     * would tell the caller that the address has an account.
     */
    public async handOverWithOneAnswer(mailKind: AuthMailKind, userId: SessionUserId): Promise<void>
    {
        try
        {
            await this.handOver(mailKind, userId);
        }
        catch (handOverFailure)
        {
            log().channel("Auth").error(
                "An auth email could not be queued or sent. The call that asked for it answered as it does for every " +
                "address, so its answer does not say that this one has an account, and the person was told nothing " +
                "went wrong. They can ask for another email.",
                {
                    mailKind: mailKind,
                    userId: userId,
                    error: ThrownValueDescriber.messageOf(handOverFailure),
                    stack: ThrownValueDescriber.stackOf(handOverFailure),
                }
            );
        }
    }
}

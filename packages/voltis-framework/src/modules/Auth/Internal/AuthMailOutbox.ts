import type { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { AuthMailHandOverOutcome } from "#voltis/modules/Auth/Enums/AuthMailHandOverOutcome";
import type { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthMailNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { AuthMailNotSentError } from "#voltis/modules/Auth/Errors/AuthMailNotSentError";
import { SendAuthMailJob } from "#voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import type { AuthMailSender } from "#voltis/modules/Auth/Internal/AuthMailSender";
import type { AuthTransactionGate } from "#voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { AuthMailHandOverReport } from "#voltis/modules/Auth/Types/AuthMailHandOverReport";
import type { SendAuthMailRequest } from "#voltis/modules/Auth/Types/SendAuthMailRequest";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { FrameworkJobQueue } from "#voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";

/**
 * Where a call that asks for an auth email hands it on: to the queue,
 * as the framework's own job, when `auth.mail.queued` is on, and to the
 * sender itself, inside the call, when it is off.
 *
 * - **Queued, the job carries which email and the user's id,** and for
 *   the notice of a changed address, the two addresses as well. It
 *   follows the queue's own contract inside a database transaction: it
 *   joins the transaction or waits for its COMMIT, and a rollback drops
 *   it. On a `sync` connection the job runs inside the call.
 * - **Not queued, the email is sent inside the call,** which is refused
 *   inside a database transaction, since a sent email cannot be taken
 *   back by a rollback.
 * - **An email that could not be sent inside the call is answered, not
 *   thrown.** That is the email sent with `auth.mail.queued` off, and
 *   the one queued on a `sync` connection, whose job runs inside the
 *   call. The call that asked for it has done its own work by then, so
 *   it answers `send-failed` where its caller can say so, and the
 *   failure is logged. A failure to queue the email is still thrown.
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
     * call is made: the call comes from work that outlived its request,
     * the app named no mail class for it, or the email would be sent
     * inside a database transaction. A caller asks this
     * before it looks any address up, so a refusal never says whether
     * an address has an account.
     */
    public async requireSendable(call: string, mailKind: AuthMailKind): Promise<void>
    {
        this.transactionGate.requireLiveScope(call);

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
     * Hands one email on, and answers what came of it: what the sender
     * did with it, `queued` when a job now holds it, or `send-failed`,
     * with the error, when it was to be sent inside the call and could
     * not be. A failure to queue it is thrown.
     */
    public async handOver(request: SendAuthMailRequest): Promise<AuthMailHandOverReport>
    {
        if (this.settings.isMailQueued === false)
        {
            return await this.sendInsideTheCall(request);
        }

        if (this.container.has(FrameworkJobQueue) === false)
        {
            throw new AuthConfigInvalidError(
                "auth.mail.queued",
                "is true, and this app has not registered the Queue module, so there is no queue to send auth mail " +
                "through. Set it to false to send each auth email inside the call that asks for it."
            );
        }

        try
        {
            await (await this.container.resolve(FrameworkJobQueue)).pushToApplicationQueue(
                SendAuthMailJob,
                request,
                {
                    ...(this.settings.mailQueueConnectionName === null ? {} : { connection: this.settings.mailQueueConnectionName }),
                    ...(this.settings.mailQueueName === null ? {} : { queue: this.settings.mailQueueName }),
                }
            );
        }
        catch (queueFailure)
        {
            // A `sync` connection runs the job inside the push, and
            // throws the job's own failure here once the job's
            // exception handlers have reported it, so it is not logged
            // a second time.
            if (queueFailure instanceof AuthMailNotSentError)
            {
                return { outcome: AuthMailHandOverOutcome.SendFailed, error: queueFailure };
            }

            throw queueFailure;
        }

        return { outcome: AuthMailHandOverOutcome.Queued };
    }

    /**
     * Sends one email now, with `auth.mail.queued` off. An email the
     * mailer could not send is logged here, since a caller that does
     * not read the answer would otherwise lose it, and answered as
     * `send-failed` with its error.
     */
    private async sendInsideTheCall(request: SendAuthMailRequest): Promise<AuthMailHandOverReport>
    {
        try
        {
            return { outcome: await this.sender.send(request) };
        }
        catch (sendFailure)
        {
            if (sendFailure instanceof AuthMailNotSentError === false)
            {
                throw sendFailure;
            }

            log().channel("Auth").error(
                "An auth email could not be sent from inside the call that asked for it. A link made for it was deleted. " +
                "A verification code, or a change of email address it carried the code for, is kept as one whose code " +
                "could not be sent. Either way the person can ask for another email at once. The call did not fail: it answered " +
                "'send-failed', with this error, where it answers what it did, and as it does for every address where " +
                "it must not say whether an address has an account.",
                {
                    mailKind: request.kind,
                    userId: request.userId,
                    error: ThrownValueDescriber.messageOf(sendFailure),
                    stack: ThrownValueDescriber.stackOf(sendFailure),
                }
            );

            return { outcome: AuthMailHandOverOutcome.SendFailed, error: sendFailure };
        }
    }

    /**
     * Hands one email on for a call whose answer must be the same for
     * every address. Whatever came of it, the call answers the same. A
     * failure that `handOver()` throws, such as a queue that could not
     * be written to, is logged here, with the user's id and never their
     * address, and is not thrown: thrown, it would tell the caller that
     * the address has an account.
     */
    public async handOverWithOneAnswer(request: SendAuthMailRequest): Promise<void>
    {
        try
        {
            await this.handOver(request);
        }
        catch (handOverFailure)
        {
            log().channel("Auth").error(
                "An auth email could not be made or queued. The call that asked for it answered as it does for every " +
                "address, so its answer does not say that this one has an account, and the person was told nothing " +
                "went wrong. They can ask for another email.",
                {
                    mailKind: request.kind,
                    userId: request.userId,
                    error: ThrownValueDescriber.messageOf(handOverFailure),
                    stack: ThrownValueDescriber.stackOf(handOverFailure),
                }
            );
        }
    }
}

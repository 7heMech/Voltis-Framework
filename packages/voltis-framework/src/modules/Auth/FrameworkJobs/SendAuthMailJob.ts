import { Job } from "@voltis/modules/Application/Job";
import { AuthMailSendOutcome } from "@voltis/modules/Auth/Enums/AuthMailSendOutcome";
import type { AuthMailSender } from "@voltis/modules/Auth/Internal/AuthMailSender";
import type { SendAuthMailRequest } from "@voltis/modules/Auth/Types/SendAuthMailRequest";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * One of the framework's own jobs: it sends a queued auth email. It is
 * handed which email and the user's id, and for the notice of a changed
 * address, the two addresses and the time of the change. The worker
 * that runs it makes the email's link or code and sends the app's mail
 * class, so no token, code or link is ever stored in the queue's
 * tables.
 *
 * It runs once: a failed attempt, a lost worker or a lapsed lease ends
 * the job in the failed jobs table, and nothing runs it again, so an
 * auth email is never sent twice. The person asks for another, which
 * replaces the link or code this one made.
 *
 * It goes on a queue of the application's, the one `auth.mail.queue`
 * names on the connection `auth.mail.connection` names, since it is
 * work the application asked for.
 */
export class SendAuthMailJob extends Job<SendAuthMailRequest>
{
    public static override readonly displayName: string = "SendAuthMailJob";

    public static override readonly runOnce: boolean = true;

    public constructor(private readonly sender: AuthMailSender)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const { request, sendOutcome } = await this.sender.sendQueued(this.payload);

        if (sendOutcome !== AuthMailSendOutcome.Sent)
        {
            log().channel("Auth").debug(
                "A queued auth email was not sent, because what it was queued for no longer holds: the user is gone, " +
                "their address or password changed since, another email of the same kind was sent to them within its " +
                "resendAfter setting, or the change of address it carried a code for no longer waits.",
                { mailKind: request.kind, userId: request.userId, reason: sendOutcome }
            );
        }
    }
}

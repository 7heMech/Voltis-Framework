import { AuthMailReading } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import type { ReadAuthMail } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { LocalSmtpServer } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { ReceivedMail } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";

/** What `waitForNextSentTo()` may be told beyond the server and the address. */
export type NextMailWait = {
    /** How many mails sent to the address the case has read already, which the wait passes over. None when left out. */
    readonly alreadyRead?: number;

    /** How long to wait for the mail; `LocalSmtpServer.DEFAULT_MAIL_WAIT_MS` when left out. */
    readonly ceilingMs?: number;
};

/** What `oneSentDuring()` answers: what the call came to, and the one mail it had sent. */
export type CallAndItsMail<ResultType> = {
    readonly result: ResultType;
    readonly mail: ReadAuthMail;
};

/**
 * The auth emails a local mail server received, picked out by the
 * address each was sent to and read with `AuthMailReading`: the live
 * tier's counterpart of `AuthMailReading.lastSentTo()`, which reads the
 * mails an in-memory driver was handed. A live case follows a link or a
 * code from the request that asked for it to the mail that carried it,
 * waiting for it when a worker or another process sends it, and counts
 * the mails one address was sent, so a wrong pick would hand a case
 * another user's token, or hide a mail sent twice.
 *
 * An address is matched as the mail's envelope names it, letter case
 * included: auth sends to the address as the account holds it.
 */
export class ReceivedAuthMails
{
    public static readonly displayName: string = "ReceivedAuthMails";

    /** Every one of `mails` sent to `address`, read, oldest first. None when no mail was sent there. */
    public static sentTo(mails: readonly ReceivedMail[], address: string): readonly ReadAuthMail[]
    {
        return mails
            .filter((mail) => mail.envelopeRecipients.includes(address))
            .map((mail) => AuthMailReading.ofReceived(mail));
    }

    /** The newest of `mails` sent to `address`, read. Fails loud, naming how many were received in all, when none was. */
    public static lastSentTo(mails: readonly ReceivedMail[], address: string): ReadAuthMail
    {
        const lastMail = ReceivedAuthMails.sentTo(mails, address).at(-1);

        if (lastMail === undefined)
        {
            throw new Error(`No mail was received for ${address}. ${String(mails.length)} mail(s) were received in all.`);
        }

        return lastMail;
    }

    /**
     * Waits until `server` has received a mail for `address` past the
     * first `alreadyRead` sent there, and answers that mail, read: the
     * next one the case has not read, never a later one, so two mails
     * that arrive at once are each read in turn. It is for a mail a
     * worker or another process sends after the call that asked for it
     * has answered. Fails loud, naming the address and how many mails
     * were received in all, when none has arrived within `ceilingMs`.
     */
    public static async waitForNextSentTo(
        server: Pick<LocalSmtpServer, "mails" | "waitForMails">,
        address: string,
        wait: NextMailWait = {}
    ): Promise<ReadAuthMail>
    {
        const alreadyRead = wait.alreadyRead ?? 0;
        const ceilingMs = wait.ceilingMs ?? LocalSmtpServer.DEFAULT_MAIL_WAIT_MS;
        const deadline = performance.now() + ceilingMs;
        let nextMail = ReceivedAuthMails.sentTo(server.mails, address)[alreadyRead];

        while (nextMail === undefined)
        {
            const remainingMs = deadline - performance.now();

            if (remainingMs <= 0)
            {
                throw ReceivedAuthMails.noMailArrived(server, address, alreadyRead, ceilingMs, null);
            }

            try
            {
                await server.waitForMails(server.mails.length + 1, remainingMs);
            }
            catch (waitFailure)
            {
                throw ReceivedAuthMails.noMailArrived(server, address, alreadyRead, ceilingMs, waitFailure);
            }

            nextMail = ReceivedAuthMails.sentTo(server.mails, address)[alreadyRead];
        }

        return nextMail;
    }

    /**
     * Runs `call`, and answers what it came to with the one mail the
     * server received for `address` while it ran. It is for an app that
     * sends each auth email inside the call that asks for it, whose mail
     * has arrived by the time the call has answered. Fails loud when the
     * call had no mail sent there, or more than one, so a case never
     * reads an older mail's link or code as the new one's.
     */
    public static async oneSentDuring<ResultType>(
        server: Pick<LocalSmtpServer, "mails">,
        address: string,
        call: () => Promise<ResultType>
    ): Promise<CallAndItsMail<ResultType>>
    {
        const mailCountBefore = ReceivedAuthMails.sentTo(server.mails, address).length;
        const result = await call();
        const mailCountAfter = ReceivedAuthMails.sentTo(server.mails, address).length;

        if (mailCountAfter !== mailCountBefore + 1)
        {
            throw new Error(`The call had ${mailCountAfter - mailCountBefore} mail(s) sent to ${address}, not one.`);
        }

        return { result: result, mail: ReceivedAuthMails.lastSentTo(server.mails, address) };
    }

    /**
     * The error `waitForNextSentTo()` fails with, naming the address and
     * how many mails were received in all, with the server's own failed
     * wait as its cause when it has one.
     */
    private static noMailArrived(
        server: Pick<LocalSmtpServer, "mails">,
        address: string,
        alreadyRead: number,
        ceilingMs: number,
        waitFailure: unknown
    ): Error
    {
        const message = `No mail number ${String(alreadyRead + 1)} for ${address} arrived within ${String(ceilingMs)} ms. `
            + `${String(server.mails.length)} mail(s) were received in all.`;

        return waitFailure === null ? new Error(message) : new Error(message, { cause: waitFailure });
    }

    /** The token the link `mail` carried. Fails loud for a mail whose link carries none. */
    public static tokenOf(mail: ReadAuthMail): string
    {
        if (mail.token === null)
        {
            throw new Error(`The ${mail.kind} mail to ${mail.to} carries no token.`);
        }

        return mail.token;
    }

    /** The code `mail` carried. Fails loud for a mail that carries none. */
    public static codeOf(mail: ReadAuthMail): string
    {
        if (mail.code === null)
        {
            throw new Error(`The ${mail.kind} mail to ${mail.to} carries no code.`);
        }

        return mail.code;
    }
}

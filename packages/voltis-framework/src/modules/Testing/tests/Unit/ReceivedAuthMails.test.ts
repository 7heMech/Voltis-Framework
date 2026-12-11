import { describe, expect, test } from "bun:test";
import { ReceivedAuthMails } from "#voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import type { ReceivedMail } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";

/**
 * Picks out the auth emails a local mail server received for one
 * address, the one mail a call had sent there, the next mail a case has
 * not read yet, waited for, and the token or code a mail carried. The
 * live cases of links and codes read every token and code this way and
 * count the mails an address was sent, so a pick that let another
 * address's mail through, lost the order, or took an older mail for the
 * new one would hand a case the wrong token or hide a second mail, and
 * a wait that never ended would hang the case instead of failing it.
 */

function receivedMail(recipient: string, kind: string): ReceivedMail
{
    const body = [`KIND:${kind}`, "LINK:http://app.test/reset-password?token=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("\n");

    return { envelopeRecipients: [recipient], parsed: { text: body } } as unknown as ReceivedMail;
}

function receivedCodeMail(recipient: string, code: string): ReceivedMail
{
    return { envelopeRecipients: [recipient], parsed: { text: `KIND:email-verification\nCODE:${code}` } } as unknown as ReceivedMail;
}

/**
 * A mail server's list of received mails that grows as a case delivers
 * one, with the server's own wait for a count of mails: enough of
 * `LocalSmtpServer` for `waitForNextSentTo()`, with no socket.
 */
class GrowingMailServer
{
    public readonly mails: ReceivedMail[] = [];

    private readonly arrivalListeners: Set<() => void> = new Set();

    public deliver(mail: ReceivedMail): void
    {
        this.mails.push(mail);

        for (const notifyArrival of this.arrivalListeners)
        {
            notifyArrival();
        }
    }

    public async waitForMails(count: number, timeoutMs: number): Promise<readonly ReceivedMail[]>
    {
        if (this.mails.length >= count)
        {
            return this.mails;
        }

        await new Promise<void>((resolve, reject) =>
        {
            const timer = setTimeout(() =>
            {
                this.arrivalListeners.delete(checkArrivals);
                reject(new Error(`Timed out waiting for ${String(count)} mail(s).`));
            }, timeoutMs);
            const checkArrivals = (): void =>
            {
                if (this.mails.length >= count)
                {
                    clearTimeout(timer);
                    this.arrivalListeners.delete(checkArrivals);
                    resolve();
                }
            };

            this.arrivalListeners.add(checkArrivals);
        });

        return this.mails;
    }
}

describe("ReceivedAuthMails", () =>
{
    test("sentTo() reads every mail sent to the address, oldest first, and passes over the mails sent to others", () =>
    {
        const mails = [
            receivedMail("ada@example.test", "password-reset"),
            receivedMail("grace@example.test", "magic-link"),
            receivedMail("ada@example.test", "first-password"),
        ];

        expect(ReceivedAuthMails.sentTo(mails, "ada@example.test").map((mail) => [mail.to, mail.kind]))
            .toEqual([["ada@example.test", "password-reset"], ["ada@example.test", "first-password"]]);
    });

    test("sentTo() matches the address as the envelope names it, so a mail to the address in other letter case is not counted", () =>
    {
        const mails = [receivedMail("ADA@example.test", "password-reset")];

        expect(ReceivedAuthMails.sentTo(mails, "ada@example.test")).toEqual([]);
    });

    test("lastSentTo() reads the newest mail sent to the address", () =>
    {
        const mails = [
            receivedMail("ada@example.test", "password-reset"),
            receivedMail("ada@example.test", "magic-link"),
            receivedMail("grace@example.test", "first-password"),
        ];

        expect(ReceivedAuthMails.lastSentTo(mails, "ada@example.test").kind).toBe("magic-link");
    });

    test("lastSentTo() fails loud when no mail was sent to the address, naming how many were received in all", () =>
    {
        const mails = [receivedMail("grace@example.test", "password-reset")];

        expect(() => ReceivedAuthMails.lastSentTo(mails, "ada@example.test"))
            .toThrow("No mail was received for ada@example.test. 1 mail(s) were received in all.");
    });

    test("oneSentDuring() answers what the call came to, with the one mail that arrived for the address while it ran, not an older one", async () =>
    {
        // The server's list of mails grows as each arrives.
        const arrivedMails: ReceivedMail[] = [receivedCodeMail("ada@example.test", "OLDC-ODE2")];
        const server = { mails: arrivedMails };

        const { result, mail } = await ReceivedAuthMails.oneSentDuring(server, "ada@example.test", async () =>
        {
            arrivedMails.push(receivedCodeMail("grace@example.test", "GRAC-EC0D"), receivedCodeMail("ada@example.test", "NEWC-ODE3"));

            return "answered";
        });

        expect([result, mail.code]).toEqual(["answered", "NEWC-ODE3"]);
    });

    test.each([
        ["no mail", []],
        ["two mails", [receivedCodeMail("ada@example.test", "ABCD-EFGH"), receivedCodeMail("ada@example.test", "JKMN-PQRS")]],
    ])("oneSentDuring() fails loud when the call had %s sent to the address, rather than hand back an older mail", async (_label, mailsDuringTheCall) =>
    {
        const arrivedMails: ReceivedMail[] = [receivedCodeMail("ada@example.test", "OLDC-ODE2")];

        await expect(ReceivedAuthMails.oneSentDuring({ mails: arrivedMails }, "ada@example.test", async () =>
        {
            arrivedMails.push(...mailsDuringTheCall);
        })).rejects.toThrow(`The call had ${mailsDuringTheCall.length} mail(s) sent to ada@example.test, not one.`);
    });

    test("waitForNextSentTo() answers at once a mail already received for the address", async () =>
    {
        const server = new GrowingMailServer();

        server.deliver(receivedCodeMail("ada@example.test", "ABCD-EFGH"));

        expect((await ReceivedAuthMails.waitForNextSentTo(server, "ada@example.test", { ceilingMs: 50 })).code).toBe("ABCD-EFGH");
    });

    test("waitForNextSentTo() waits for the address's mail, passing over the mails that arrive for other addresses first", async () =>
    {
        const server = new GrowingMailServer();
        const waiting = ReceivedAuthMails.waitForNextSentTo(server, "ada@example.test", { ceilingMs: 1_000 });

        server.deliver(receivedCodeMail("grace@example.test", "GRAC-EC0D"));
        server.deliver(receivedCodeMail("ada@example.test", "ABCD-EFGH"));

        expect((await waiting).code).toBe("ABCD-EFGH");
    });

    test("waitForNextSentTo() answers the mail after those already read, never a later one, so two mails that arrived at once are each read in turn", async () =>
    {
        const server = new GrowingMailServer();

        server.deliver(receivedCodeMail("ada@example.test", "ABCD-EFGH"));
        server.deliver(receivedCodeMail("ada@example.test", "JKMN-PQRS"));
        server.deliver(receivedCodeMail("ada@example.test", "TUVW-XYZ2"));

        expect((await ReceivedAuthMails.waitForNextSentTo(server, "ada@example.test", { alreadyRead: 1, ceilingMs: 50 })).code).toBe("JKMN-PQRS");
    });

    test("waitForNextSentTo() fails loud within its ceiling when no further mail arrives for the address, naming the address and how many mails were received in all", async () =>
    {
        const server = new GrowingMailServer();

        server.deliver(receivedCodeMail("ada@example.test", "ABCD-EFGH"));
        server.deliver(receivedCodeMail("grace@example.test", "GRAC-EC0D"));

        await expect(ReceivedAuthMails.waitForNextSentTo(server, "ada@example.test", { alreadyRead: 1, ceilingMs: 50 }))
            .rejects.toThrow("No mail number 2 for ada@example.test arrived within 50 ms. 2 mail(s) were received in all.");
    });

    test("tokenOf() and codeOf() read what a mail carried, and fail loud for a mail that carries none", () =>
    {
        const [resetMail] = ReceivedAuthMails.sentTo([receivedMail("ada@example.test", "password-reset")], "ada@example.test");
        const [codeMail] = ReceivedAuthMails.sentTo([receivedCodeMail("ada@example.test", "ABCD-EFGH")], "ada@example.test");

        if (resetMail === undefined || codeMail === undefined)
        {
            throw new Error("Both mails are read.");
        }

        expect([ReceivedAuthMails.tokenOf(resetMail), ReceivedAuthMails.codeOf(codeMail)]).toEqual(["AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE", "ABCD-EFGH"]);
        expect(() => ReceivedAuthMails.codeOf(resetMail)).toThrow("The password-reset mail to ada@example.test carries no code.");
        expect(() => ReceivedAuthMails.tokenOf(codeMail)).toThrow("The email-verification mail to ada@example.test carries no token.");
    });
});

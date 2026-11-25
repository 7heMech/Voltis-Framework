import { afterEach } from "bun:test";
import { simpleParser } from "mailparser";
import type { ParsedMail } from "mailparser";
import { SMTPServer } from "smtp-server";
import type { SMTPServerAuthentication, SMTPServerAuthenticationResponse, SMTPServerDataStream, SMTPServerSession } from "smtp-server";

import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import type { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/** How a local server is started; every option has a default. */
export type LocalSmtpServerOptions = {
    /**
     * How the server encrypts: `'none'` speaks plain text and offers no
     * STARTTLS, `'starttls'` offers the upgrade, `'tls'` encrypts from the
     * first byte. `'none'` when omitted.
     */
    readonly encryption?: MailEncryption;

    /** The certificate the server encrypts with. Required for `'starttls'` and `'tls'`. */
    readonly certificate?: TestCertificate;

    /** When given, the server refuses every mail from a client that has not logged in with these. */
    readonly login?: { readonly username: string; readonly password: string };

    /** How long the server waits before it greets a client, for a greeting timeout case. No wait when omitted. */
    readonly greetingDelayMs?: number;
};

/** One mail the server accepted, as it saw it on the wire. */
export type ReceivedMail = {
    /** The sender the client named in `MAIL FROM`, or `null` for an empty reverse path. */
    readonly envelopeSender: string | null;

    /** The recipients the client named in `RCPT TO` and the server accepted, in order. */
    readonly envelopeRecipients: readonly string[];

    /** The username the client logged in with, or `null` when it did not log in. */
    readonly loggedInAs: string | null;

    /** The message as it arrived, headers and body, decoded from its bytes as UTF-8. */
    readonly source: string;

    /** The message as `mailparser` reads it, with every `cid:` link left as it was sent. */
    readonly parsed: ParsedMail;
};

/** A refusal the server was told to give, with the SMTP reply code it gives it with. */
type ScheduledRefusal = {
    readonly responseCode: number;
    readonly message: string;
};

/**
 * An SMTP server inside the test process, on `127.0.0.1` and a port the
 * operating system chose, for the tests that hand mail to a real mail
 * server without reaching one outside the machine. It keeps every mail it
 * accepts, and can be told to refuse a recipient, refuse a message, take
 * a message and never answer, or refuse a connection.
 *
 * `mailerConfig()` is the one source of its address: every SMTP test
 * takes its mailer's config from there, so no test names a mail host of
 * its own. `installTeardown()` stops every server a case started.
 */
export class LocalSmtpServer
{
    public static readonly displayName: string = "LocalSmtpServer";

    /** The address every local server listens on. */
    public static readonly HOST: string = "127.0.0.1";

    /** How long `stop()` waits for the server to close before it fails, naming the port. */
    public static readonly STOP_TIMEOUT_MS: number = 5_000;

    /** How long `waitForMails()` waits when a case names no timeout. */
    public static readonly DEFAULT_MAIL_WAIT_MS: number = 5_000;

    /** How long the server gives an open connection to finish once it is told to close. */
    private static readonly CLOSE_TIMEOUT_MS: number = 1_000;

    private static readonly runningServers: Set<LocalSmtpServer> = new Set<LocalSmtpServer>();

    private readonly receivedMails: ReceivedMail[] = [];

    /** Each address a case told the server to refuse, with its refusal and how many more times to give it. */
    private readonly refusedRecipients: Map<string, ScheduledRefusal & { remaining: number }> = new Map<string, ScheduledRefusal & { remaining: number }>();

    private readonly messageRefusalsToGive: ScheduledRefusal[] = [];

    /** The replies of the messages left unanswered, each of which `stop()` answers with a failure. */
    private readonly unansweredMessageReplies: Array<(error: Error) => void> = [];

    private messagesToLeaveUnanswered: number = 0;

    private connectionRefusalsToGive: number = 0;

    private acceptedConnections: number = 0;

    private readonly mailArrivalListeners: Set<() => void> = new Set<() => void>();

    private listeningPort: number | null = null;

    private readonly server: SMTPServer;

    private constructor(private readonly options: LocalSmtpServerOptions)
    {
        const encryption = options.encryption ?? MailEncryption.None;

        this.server = new SMTPServer({
            secure: encryption === MailEncryption.Tls,
            ...(options.certificate === undefined ? {} : { key: options.certificate.privateKeyPem, cert: options.certificate.certificatePem }),
            disabledCommands: encryption === MailEncryption.None ? ["STARTTLS"] : [],
            authOptional: options.login === undefined,
            allowInsecureAuth: true,
            disableReverseLookup: true,
            logger: false,
            closeTimeout: LocalSmtpServer.CLOSE_TIMEOUT_MS,
            onConnect: (session, callback) =>
            {
                this.answerConnection(session, callback);
            },
            onAuth: (authentication, session, callback) =>
            {
                this.answerLogin(authentication, session, callback);
            },
            onRcptTo: (address, _session, callback) =>
            {
                this.answerRecipient(address.address, callback);
            },
            onData: (stream, session, callback) =>
            {
                this.collectMessage(stream, session, callback);
            },
        });
        this.server.on("error", (serverError: Error) =>
        {
            this.logServerErrorToConsole(serverError);
        });
    }

    /** Starts a server and waits until it is listening. */
    public static async start(options: LocalSmtpServerOptions = {}): Promise<LocalSmtpServer>
    {
        const encryption = options.encryption ?? MailEncryption.None;

        if (encryption !== MailEncryption.None && options.certificate === undefined)
        {
            throw new Error(`A local SMTP server with encryption '${encryption}' needs a certificate: pass one made by TestCertificate.create().`);
        }

        const localServer = new LocalSmtpServer(options);

        await localServer.listen();
        LocalSmtpServer.runningServers.add(localServer);

        return localServer;
    }

    /** Stops every server still running after each case of the file that calls it. */
    public static installTeardown(): void
    {
        afterEach(async () =>
        {
            await LocalSmtpServer.stopAll();
        });
    }

    /** Stops every server still running, and fails naming any that would not stop. */
    public static async stopAll(): Promise<void>
    {
        const stopFailures: string[] = [];

        for (const localServer of [...LocalSmtpServer.runningServers])
        {
            try
            {
                await localServer.stop();
            }
            catch (stopError)
            {
                stopFailures.push(String(stopError));
            }
        }

        if (stopFailures.length > 0)
        {
            throw new Error(`Local SMTP servers did not stop: ${stopFailures.join("; ")}`);
        }
    }

    /** The port the server listens on. */
    public get port(): number
    {
        if (this.listeningPort === null)
        {
            throw new Error("The local SMTP server is not listening.");
        }

        return this.listeningPort;
    }

    /** Every mail the server accepted, in the order it accepted them. */
    public get mails(): readonly ReceivedMail[]
    {
        return [...this.receivedMails];
    }

    /** How many connections the server has accepted since it started, refused ones included. */
    public get connectionsAccepted(): number
    {
        return this.acceptedConnections;
    }

    /** How many connections are open now. */
    public get openConnections(): number
    {
        return this.server.connections.size;
    }

    /**
     * A mailer's config that sends to this server, with the encryption it
     * speaks and, when it requires one, its login. `overrides` go over it,
     * for a case about a wrong password or a short timeout.
     */
    public mailerConfig(overrides: Partial<Omit<SmtpMailerConfig, "driver">> = {}): SmtpMailerConfig
    {
        return {
            driver: "smtp",
            host: LocalSmtpServer.HOST,
            port: this.port,
            encryption: this.options.encryption ?? MailEncryption.None,
            ...(this.options.login === undefined
                ? {}
                : { username: this.options.login.username, password: this.options.login.password }),
            ...overrides,
        };
    }

    /**
     * Refuses `address` at `RCPT TO`, with the reply code `refusal` names:
     * 550, a mailbox the server does not have, unless it names another,
     * such as 451, the temporary refusal of a server that greylists. The
     * address is refused `refusal.times` times, then accepted, or in every
     * later mail when no number is given.
     */
    public refuseRecipient(address: string, refusal: { readonly responseCode?: number; readonly times?: number } = {}): void
    {
        const responseCode = refusal.responseCode ?? 550;

        this.refusedRecipients.set(address, {
            responseCode: responseCode,
            message: responseCode >= 500 ? `No mailbox here by the name ${address}` : `Try ${address} again later`,
            remaining: refusal.times ?? Number.POSITIVE_INFINITY,
        });
    }

    /** Refuses the next message once its data has arrived. The one after it is accepted again. */
    public refuseNextMessage(responseCode: number = 554): void
    {
        this.messageRefusalsToGive.push({ responseCode: responseCode, message: "The message was refused by the local test server" });
    }

    /**
     * Takes the next message's data and never answers it, as a server that
     * stops responding mid-send does. The client waits until its own
     * timeout, or until the server is stopped.
     */
    public leaveNextMessageUnanswered(): void
    {
        this.messagesToLeaveUnanswered += 1;
    }

    /** Refuses the next connection at its greeting. */
    public refuseNextConnection(): void
    {
        this.connectionRefusalsToGive += 1;
    }

    /**
     * Waits until the server has accepted `count` mails in all, and
     * returns them. Fails, saying how many arrived, when they have not
     * arrived within `timeoutMs`.
     */
    public async waitForMails(count: number, timeoutMs: number = LocalSmtpServer.DEFAULT_MAIL_WAIT_MS): Promise<readonly ReceivedMail[]>
    {
        let checkArrivals: () => void = () => undefined;
        const arrived = new Promise<void>((resolve) =>
        {
            checkArrivals = (): void =>
            {
                if (this.receivedMails.length >= count)
                {
                    resolve();
                }
            };
        });

        this.mailArrivalListeners.add(checkArrivals);
        checkArrivals();

        try
        {
            if (await PromiseSettlement.fulfilledWithin(arrived, timeoutMs) === false)
            {
                throw new Error(
                    `The local SMTP server on port ${this.port} received ${this.receivedMails.length} of the ` +
                    `${count} mails waited for within ${timeoutMs}ms.`
                );
            }
        }
        finally
        {
            this.mailArrivalListeners.delete(checkArrivals);
        }

        return this.mails;
    }

    /**
     * Answers every message left unanswered with a failure, closes the
     * server and its connections, and waits for it to close. Fails,
     * naming the port, when it has not closed within `STOP_TIMEOUT_MS`.
     */
    public async stop(): Promise<void>
    {
        LocalSmtpServer.runningServers.delete(this);

        for (const replyToMessage of this.unansweredMessageReplies.splice(0))
        {
            replyToMessage(new Error("The local test server is stopping"));
        }

        const port = this.listeningPort;
        const closed = new Promise<void>((resolve) =>
        {
            this.server.close(() =>
            {
                resolve();
            });
        });

        if (await PromiseSettlement.settledWithin(closed, LocalSmtpServer.STOP_TIMEOUT_MS) === false)
        {
            throw new Error(`The local SMTP server on port ${port} did not close within ${LocalSmtpServer.STOP_TIMEOUT_MS}ms.`);
        }

        this.listeningPort = null;
    }

    private async listen(): Promise<void>
    {
        await new Promise<void>((resolve, reject) =>
        {
            const listener = this.server.listen(0, LocalSmtpServer.HOST, () =>
            {
                const address = listener.address();

                if (address === null || typeof address === "string")
                {
                    reject(new Error("The local SMTP server is listening, but reports no port."));

                    return;
                }

                this.listeningPort = address.port;
                resolve();
            });

            listener.once("error", reject);
        });
    }

    private answerConnection(_session: SMTPServerSession, callback: (error?: Error | null) => void): void
    {
        this.acceptedConnections += 1;

        if (this.connectionRefusalsToGive > 0)
        {
            this.connectionRefusalsToGive -= 1;
            callback(LocalSmtpServer.replyError(421, "The local test server refused this connection"));

            return;
        }

        const greetingDelayMs = this.options.greetingDelayMs ?? 0;

        if (greetingDelayMs > 0)
        {
            setTimeout(() =>
            {
                callback();
            }, greetingDelayMs);

            return;
        }

        callback();
    }

    private answerLogin(
        authentication: SMTPServerAuthentication,
        _session: SMTPServerSession,
        callback: (error: Error | null | undefined, response?: SMTPServerAuthenticationResponse) => void
    ): void
    {
        const login = this.options.login;

        if (login !== undefined && authentication.username === login.username && authentication.password === login.password)
        {
            callback(null, { user: authentication.username });

            return;
        }

        callback(LocalSmtpServer.replyError(535, "The username or password is not the one the local test server takes"));
    }

    private answerRecipient(address: string, callback: (error?: Error | null) => void): void
    {
        const refusal = this.refusedRecipients.get(address);

        if (refusal !== undefined && refusal.remaining > 0)
        {
            refusal.remaining -= 1;
            callback(LocalSmtpServer.replyError(refusal.responseCode, refusal.message));

            return;
        }

        callback();
    }

    private collectMessage(
        stream: SMTPServerDataStream,
        session: SMTPServerSession,
        callback: (error?: Error | null) => void
    ): void
    {
        const chunks: Buffer[] = [];

        stream.on("data", (chunk: Buffer) =>
        {
            chunks.push(chunk);
        });
        stream.on("end", () =>
        {
            void this.answerMessage(Buffer.concat(chunks), session, callback);
        });
    }

    /**
     * Gives the answer a case scheduled, or records the mail and accepts
     * it. A mail that cannot be parsed is refused with what the parser
     * said, so a test sees the failure rather than a mail it cannot read.
     */
    private async answerMessage(raw: Buffer, session: SMTPServerSession, callback: (error?: Error | null) => void): Promise<void>
    {
        if (this.messagesToLeaveUnanswered > 0)
        {
            this.messagesToLeaveUnanswered -= 1;
            this.unansweredMessageReplies.push(callback);

            return;
        }

        const refusal = this.messageRefusalsToGive.shift();

        if (refusal !== undefined)
        {
            callback(LocalSmtpServer.replyError(refusal.responseCode, refusal.message));

            return;
        }

        try
        {
            const parsed = await simpleParser(raw, { keepCidLinks: true });
            const mailFrom = session.envelope.mailFrom;

            this.receivedMails.push({
                envelopeSender: mailFrom === false || mailFrom.address === "" ? null : mailFrom.address,
                envelopeRecipients: session.envelope.rcptTo.map((recipient) => recipient.address),
                loggedInAs: typeof session.user === "string" ? session.user : null,
                source: new TextDecoder("utf-8").decode(raw),
                parsed: parsed,
            });
        }
        catch (parseError)
        {
            callback(LocalSmtpServer.replyError(554, `The local test server could not parse the message: ${String(parseError)}`));

            return;
        }

        callback();
        this.notifyMailArrivalListeners();
    }

    private notifyMailArrivalListeners(): void
    {
        for (const checkArrivals of [...this.mailArrivalListeners])
        {
            checkArrivals();
        }
    }

    /**
     * A server error outside any one mail, such as a client resetting its
     * connection, is part of what some cases do on purpose. It is kept on
     * the console for a case that fails for another reason, and never
     * thrown, since nothing is waiting on it.
     */
    private logServerErrorToConsole(serverError: Error): void
    {
        console.debug(`The local SMTP server on port ${this.listeningPort ?? "(not listening)"} reported: ${serverError.message}`);
    }

    private static replyError(responseCode: number, message: string): Error
    {
        return Object.assign(new Error(message), { responseCode: responseCode });
    }
}

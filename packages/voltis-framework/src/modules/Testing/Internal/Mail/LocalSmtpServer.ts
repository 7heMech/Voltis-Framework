import { afterEach } from "bun:test";
import { simpleParser } from "mailparser";
import type { ParsedMail } from "mailparser";
import { SMTPServer } from "smtp-server";
import type { SMTPServerAuthentication, SMTPServerAuthenticationResponse, SMTPServerDataStream, SMTPServerSession } from "smtp-server";

import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { SmtpMailDriver } from "@voltis/modules/Mail/Drivers/Smtp/SmtpMailDriver";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { DriverReceipt } from "@voltis/modules/Mail/Types/DriverReceipt";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import { MailTestWiring } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import type { MailTestWiringOptions } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import type { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";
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

/** One header field at the top of a message, as it arrived. */
export type ReceivedHeaderField = {
    /** The field's name as the client wrote it, such as `Message-ID`. */
    readonly name: string;

    /**
     * The field's value as it arrived, still encoded, with any folded
     * continuation lines joined back on and the white space around it
     * removed.
     */
    readonly value: string;
};

/** One mail the server accepted, as it saw it on the wire. */
export type ReceivedMail = {
    /** The sender the client named in `MAIL FROM`, or `null` for an empty reverse path. */
    readonly envelopeSender: string | null;

    /** The recipients the client named in `RCPT TO` and the server accepted, in order. */
    readonly envelopeRecipients: readonly string[];

    /** The username the client logged in with, or `null` when it did not log in. */
    readonly loggedInAs: string | null;

    /**
     * Whether the connection the mail came over was encrypted: from its
     * first byte, or upgraded with STARTTLS before the mail was sent.
     */
    readonly isEncrypted: boolean;

    /** The message as it arrived, headers and body, decoded from its bytes as UTF-8. */
    readonly source: string;

    /**
     * The header fields at the top of the message, in the order they
     * arrived and with nothing decoded: what a case counts to know how
     * many of a header the message carries, which a parsed mail cannot
     * tell it.
     */
    readonly headerFields: readonly ReceivedHeaderField[];

    /** The message as `mailparser` reads it, with every `cid:` link left as it was sent. */
    readonly parsed: ParsedMail;
};

/**
 * A listener on `127.0.0.1` that accepts every connection and never
 * writes a byte to it, from `startSilentListener()`: a client that waits
 * for the other end to speak first, such as one starting a TLS handshake,
 * waits until its own timeout.
 */
export type SilentListener = {
    /** The port the listener listens on, on 127.0.0.1. */
    readonly port: number;

    /** A mailer's config for the listener's port, with `'tls'`, so a driver waits in its TLS handshake. */
    readonly mailerConfig: SmtpMailerConfig;

    /** Each chunk of bytes clients have sent the listener, in the order it arrived, none of which it answered. */
    readonly receivedChunks: readonly Uint8Array[];
};

/** What `smtpDriverFor()` builds a driver with beside its mailer's config. */
export type LocalSmtpDriverOptions = {
    /**
     * A certificate the driver trusts beside the system's certificate
     * authorities, as no app's driver can be told to. Without one, the
     * driver trusts only the system's, exactly as an app's does.
     */
    readonly trusting?: TestCertificate;
};

/** The mailer settings a driver for one server is given over that server's own. */
type MailerConfigOverrides = Partial<Omit<SmtpMailerConfig, "driver">>;

/**
 * What `createMailTestWiring()` builds a Mail module with: everything
 * `MailTestWiring` takes but the mail config and the drivers, which the
 * server decides, and the mailer settings to give over its own.
 */
export type LocalMailTestWiringOptions = Omit<MailTestWiringOptions, "mail" | "replacesDrivers"> & {
    /** Over the server's mailer config, as `mailerConfig()` takes them, for a case about a wrong password or a pool. */
    readonly mailerOverrides?: MailerConfigOverrides;
};

/** A refusal the server was told to give, with the SMTP reply code it gives it with. */
type ScheduledRefusal = {
    readonly responseCode: number;
    readonly message: string;
};

/**
 * What the server knew of a message's sender, recipients, login and
 * encryption when its data arrived, kept so an answer given later records
 * the message as it arrived.
 */
type ArrivedEnvelope = Omit<ReceivedMail, "source" | "headerFields" | "parsed">;

/** The SMTP library's reply to one message, which accepts it when called with nothing and refuses it when called with an error. */
type MessageReply = (error?: Error | null) => void;

/**
 * An SMTP server inside the test process, on `127.0.0.1` and a port the
 * operating system chose, for the tests that hand mail to a real mail
 * server without reaching one outside the machine. It keeps every mail it
 * accepts, and can be told to refuse a recipient, refuse a message, take
 * a message and never answer, answer a message only after a delay, take a
 * message and close its connection without answering, or refuse a
 * connection. It counts the messages whose answer it is holding back and
 * the connections open to it, so a case can wait for either, and the
 * logins clients tried, so a case can show a client never sent one.
 *
 * `mailerConfig()` is the one source of its address: every SMTP test
 * takes its mailer's config from there, so no test names a mail host of
 * its own. `closedPortMailerConfig()` and `startSilentListener()` give the
 * config of a port on `127.0.0.1` that refuses a connection, and of one
 * that accepts it and never speaks. `smtpDriverFor()` builds the
 * framework's SMTP driver for any of these configs, and `smtpDriver()`
 * one for this server that trusts its certificate, so every SMTP test
 * builds it one way; `sendAndClose()` sends one mail through a driver and
 * closes it. `createMailTestWiring()` builds a Mail module that sends to
 * this server. `installTeardown()` closes every such Mail module, then
 * stops every server and listener a case started.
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

    /** How long `waitForMessagesAwaitingAnswer()` and `waitForOpenConnections()` wait when a case names no timeout. */
    public static readonly DEFAULT_STATE_WAIT_MS: number = 5_000;

    /** How long the server gives an open connection to finish once it is told to close. */
    private static readonly CLOSE_TIMEOUT_MS: number = 1_000;

    /** The mailer name every driver from `smtpDriverFor()` is built under, which each of its errors names. */
    public static readonly MAILER_NAME: string = "local";

    /** How often the waits that have no event to listen for look at the server again. */
    private static readonly POLL_INTERVAL_MS: number = 10;

    private static readonly runningServers: Set<LocalSmtpServer> = new Set<LocalSmtpServer>();

    private static readonly runningSilentListeners: Set<Bun.TCPSocketListener<undefined>> = new Set<Bun.TCPSocketListener<undefined>>();

    /** Each Mail module `createMailTestWiring()` built and `stopAll()` has not yet closed. */
    private static readonly openWirings: Set<MailTestWiring> = new Set<MailTestWiring>();

    private readonly receivedMails: ReceivedMail[] = [];

    /** Each address a case told the server to refuse, with its refusal and how many more times to give it. */
    private readonly refusedRecipients: Map<string, ScheduledRefusal & { remaining: number }> = new Map<string, ScheduledRefusal & { remaining: number }>();

    private readonly messageRefusalsToGive: ScheduledRefusal[] = [];

    /** The replies of the messages left unanswered, each of which `stop()` answers with a failure. */
    private readonly unansweredMessageReplies: MessageReply[] = [];

    private messagesToLeaveUnanswered: number = 0;

    private messagesToDrop: number = 0;

    /** How long to hold back the answer to each of the next messages, in the order they arrive. */
    private readonly messageAnswerDelaysMs: number[] = [];

    /**
     * Each answer being held back for a delay, by the timer that gives
     * it, with the reply that `stop()` answers with a failure when the
     * server stops before the delay ends.
     */
    private readonly delayedMessageReplies: Map<ReturnType<typeof setTimeout>, MessageReply> = new Map<ReturnType<typeof setTimeout>, MessageReply>();

    private connectionRefusalsToGive: number = 0;

    private acceptedConnections: number = 0;

    private attemptedLogins: number = 0;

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

    /**
     * A mailer's config for a port on 127.0.0.1 that nothing listens on,
     * for a case about a mail server that cannot be reached: the port of
     * a server started for the purpose and stopped again, so a send
     * through it is refused at its connection. Start any server the case
     * needs before calling this, so the freed port cannot be handed to it.
     */
    public static async closedPortMailerConfig(): Promise<SmtpMailerConfig>
    {
        const freedServer = await LocalSmtpServer.start();
        const mailerConfig = freedServer.mailerConfig();

        await freedServer.stop();

        return mailerConfig;
    }

    /**
     * Starts a listener on 127.0.0.1 that accepts every connection, keeps
     * what a client sends it and never writes back, for a case about a
     * connection that opens and then waits: a driver with `'tls'` sends
     * the first message of its TLS handshake and waits for an answer that
     * never comes, so only its connect timeout ends the wait. `stopAll()`
     * stops it, closing every connection it holds.
     */
    public static startSilentListener(): SilentListener
    {
        const receivedChunks: Uint8Array[] = [];
        const listener = Bun.listen<undefined>({
            hostname: LocalSmtpServer.HOST,
            port: 0,
            socket: {
                data: function(_socket, chunk: Uint8Array): void
                {
                    receivedChunks.push(Uint8Array.from(chunk));
                },
            },
        });

        LocalSmtpServer.runningSilentListeners.add(listener);

        return {
            port: listener.port,
            mailerConfig: { driver: "smtp", host: LocalSmtpServer.HOST, port: listener.port, encryption: MailEncryption.Tls },
            receivedChunks: receivedChunks,
        };
    }

    /**
     * The SMTP driver as the module builds it for a mailer with
     * `mailerConfig`, named `MAILER_NAME`: the settings read through
     * `MailSettings`, as the module reads an app's config. With
     * `options.trusting`, it also trusts that certificate, so it checks
     * the certificate of a local server a case started with it, chain and
     * name, as it checks a real server's.
     */
    public static smtpDriverFor(mailerConfig: SmtpMailerConfig, options: LocalSmtpDriverOptions = {}): SmtpMailDriver
    {
        const settings = MailSettings.fromConfig(
            { default: LocalSmtpServer.MAILER_NAME, mailers: { [LocalSmtpServer.MAILER_NAME]: mailerConfig } },
            null
        ).mailers.get(LocalSmtpServer.MAILER_NAME);

        if (settings?.driver !== "smtp")
        {
            throw new Error(`The mailer '${LocalSmtpServer.MAILER_NAME}' was not read as an SMTP mailer: give smtpDriverFor() an SMTP mailer's config.`);
        }

        return new SmtpMailDriver(
            LocalSmtpServer.MAILER_NAME,
            settings,
            options.trusting === undefined ? {} : { trustedCertificateAuthorities: [options.trusting.certificatePem] }
        );
    }

    /**
     * Sends `mail` through `driver` and closes the driver whatever
     * happens: resolves with the receipt, or rejects with what the send
     * threw, unchanged. How a case sends one mail through a driver it
     * built for that one mail, so no driver is left open behind it.
     */
    public static async sendAndClose(
        driver: SmtpMailDriver,
        mail: OutgoingMail = TestOutgoingMails.of(),
        signal?: AbortSignal
    ): Promise<DriverReceipt>
    {
        try
        {
            return await driver.send(mail, signal);
        }
        finally
        {
            await driver.close();
        }
    }

    /**
     * The header fields at the top of `received` named `fieldName`, in
     * any case, in the order they arrived: how a case counts how many of
     * a header a message carries.
     */
    public static headerFieldsNamed(received: ReceivedMail, fieldName: string): readonly ReceivedHeaderField[]
    {
        return received.headerFields.filter((field) => field.name.toLowerCase() === fieldName.toLowerCase());
    }

    /**
     * After each case of the file that calls it, closes every Mail module
     * `createMailTestWiring()` built, then stops every server and silent
     * listener still running.
     */
    public static installTeardown(): void
    {
        afterEach(async () =>
        {
            await LocalSmtpServer.stopAll();
        });
    }

    /**
     * Closes every Mail module `createMailTestWiring()` built, so its
     * drivers end their connections before the servers go, then stops
     * every silent listener, closing the connections it holds, then every
     * server still running. Fails naming any Mail module that would not
     * close and any server that would not stop.
     */
    public static async stopAll(): Promise<void>
    {
        const stopFailures: string[] = [];

        for (const wiring of [...LocalSmtpServer.openWirings])
        {
            LocalSmtpServer.openWirings.delete(wiring);

            try
            {
                await wiring.manager.close();
            }
            catch (closeError)
            {
                stopFailures.push(`a Mail module built by createMailTestWiring() did not close: ${String(closeError)}`);
            }
        }

        for (const silentListener of [...LocalSmtpServer.runningSilentListeners])
        {
            LocalSmtpServer.runningSilentListeners.delete(silentListener);
            silentListener.stop(true);
        }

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
            throw new Error(`The local SMTP servers' teardown failed: ${stopFailures.join("; ")}`);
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
     * How many times a client has tried to log in, the logins the server
     * accepted and those it refused: zero shows a client never sent its
     * username and password to the server.
     */
    public get loginAttempts(): number
    {
        return this.attemptedLogins;
    }

    /**
     * How many messages have arrived whose answer the server is holding
     * back now: those left unanswered, and those whose delayed answer has
     * not been given yet.
     */
    public get messagesAwaitingAnswer(): number
    {
        return this.unansweredMessageReplies.length + this.delayedMessageReplies.size;
    }

    /**
     * A mailer's config that sends to this server, with the encryption it
     * speaks and, when it requires one, its login. `overrides` go over it,
     * for a case about a wrong password or a short timeout.
     */
    public mailerConfig(overrides: MailerConfigOverrides = {}): SmtpMailerConfig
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
     * The SMTP driver for this server, as `smtpDriverFor()` builds it for
     * `mailerConfig(overrides)`, trusting the certificate the server was
     * started with, so it checks that certificate's chain and name as it
     * would a real server's. A server started with no certificate gives a
     * driver that trusts only the system's certificate authorities.
     */
    public smtpDriver(overrides: MailerConfigOverrides = {}): SmtpMailDriver
    {
        return LocalSmtpServer.smtpDriverFor(
            this.mailerConfig(overrides),
            this.options.certificate === undefined ? {} : { trusting: this.options.certificate }
        );
    }

    /**
     * A Mail module whose one mailer, the default, is named `MAILER_NAME`
     * and sends to this server through the SMTP driver the module builds
     * from `mailerConfig(options.mailerOverrides)`, as an app's does. That
     * driver trusts only the system's certificate authorities, so a case
     * that sends through it uses a server with no encryption. The module
     * is closed by `stopAll()`, and so by the teardown `installTeardown()`
     * installs.
     */
    public async createMailTestWiring(options: LocalMailTestWiringOptions = {}): Promise<MailTestWiring>
    {
        const { mailerOverrides, ...wiringOptions } = options;
        const wiring = await MailTestWiring.create({
            ...wiringOptions,
            replacesDrivers: false,
            mail: {
                default: LocalSmtpServer.MAILER_NAME,
                mailers: { [LocalSmtpServer.MAILER_NAME]: this.mailerConfig(mailerOverrides) },
            },
        });

        LocalSmtpServer.openWirings.add(wiring);

        return wiring;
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

    /**
     * Takes the next message's data and holds its answer back for
     * `delayMs`, then gives the answer it would have given at once: it
     * accepts and records the message, or gives a refusal a case
     * scheduled. A client whose own timeout is shorter gives up first.
     */
    public delayNextMessageAnswer(delayMs: number): void
    {
        this.messageAnswerDelaysMs.push(delayMs);
    }

    /**
     * Takes the next message's data, then closes its connection without
     * answering it and without recording the mail, as a server that goes
     * down mid-send does. The client cannot tell whether the mail was
     * delivered. A drop is given before any other answer a case scheduled
     * for the same message.
     */
    public dropNextMessage(): void
    {
        this.messagesToDrop += 1;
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
     * Waits until the server is holding back the answer to `count`
     * messages, so a case knows its sends are under way and waiting on
     * the server. Fails, saying how many it holds, when that has not
     * happened within `timeoutMs`.
     */
    public async waitForMessagesAwaitingAnswer(count: number, timeoutMs: number = LocalSmtpServer.DEFAULT_STATE_WAIT_MS): Promise<void>
    {
        if (await LocalSmtpServer.pollUntil(() => this.messagesAwaitingAnswer === count, timeoutMs) === false)
        {
            throw new Error(
                `The local SMTP server on port ${this.port} holds the answer to ${this.messagesAwaitingAnswer} messages, ` +
                `not the ${count} waited for within ${timeoutMs}ms.`
            );
        }
    }

    /**
     * Waits until exactly `count` connections are open to the server, as
     * a case waits for a client to close the connections it kept. Fails,
     * saying how many are open, when that has not happened within
     * `timeoutMs`.
     */
    public async waitForOpenConnections(count: number, timeoutMs: number = LocalSmtpServer.DEFAULT_STATE_WAIT_MS): Promise<void>
    {
        if (await LocalSmtpServer.pollUntil(() => this.openConnections === count, timeoutMs) === false)
        {
            throw new Error(
                `The local SMTP server on port ${this.port} has ${this.openConnections} connections open, ` +
                `not the ${count} waited for within ${timeoutMs}ms.`
            );
        }
    }

    /**
     * Answers every message left unanswered, or whose delayed answer is
     * still to come, with a failure, closes the server and its
     * connections, and waits for it to close. Fails, naming the port,
     * when it has not closed within `STOP_TIMEOUT_MS`.
     */
    public async stop(): Promise<void>
    {
        LocalSmtpServer.runningServers.delete(this);

        const stoppingError = new Error("The local test server is stopping");

        for (const replyToMessage of this.unansweredMessageReplies.splice(0))
        {
            replyToMessage(stoppingError);
        }

        for (const [answerTimer, replyToMessage] of [...this.delayedMessageReplies])
        {
            clearTimeout(answerTimer);
            this.delayedMessageReplies.delete(answerTimer);
            replyToMessage(stoppingError);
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

        this.attemptedLogins += 1;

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
        callback: MessageReply
    ): void
    {
        const chunks: Buffer[] = [];

        stream.on("data", (chunk: Buffer) =>
        {
            chunks.push(chunk);
        });
        stream.on("end", () =>
        {
            this.answerMessage(Buffer.concat(chunks), LocalSmtpServer.envelopeOf(session), session.id, callback);
        });
    }

    /**
     * Drops the connection when a case asked for that, holds the answer
     * back when a case asked for that, by leaving it unanswered or giving
     * it after a delay, and otherwise gives it now.
     */
    private answerMessage(raw: Buffer, arrivedEnvelope: ArrivedEnvelope, sessionId: string, callback: MessageReply): void
    {
        if (this.messagesToDrop > 0)
        {
            this.messagesToDrop -= 1;
            this.closeConnectionWithoutAnswer(sessionId, callback);

            return;
        }

        if (this.messagesToLeaveUnanswered > 0)
        {
            this.messagesToLeaveUnanswered -= 1;
            this.unansweredMessageReplies.push(callback);

            return;
        }

        const answerDelayMs = this.messageAnswerDelaysMs.shift();

        if (answerDelayMs !== undefined)
        {
            const answerTimer = setTimeout(() =>
            {
                this.delayedMessageReplies.delete(answerTimer);
                void this.giveMessageAnswer(raw, arrivedEnvelope, callback);
            }, answerDelayMs);

            this.delayedMessageReplies.set(answerTimer, callback);

            return;
        }

        void this.giveMessageAnswer(raw, arrivedEnvelope, callback);
    }

    /**
     * Closes the connection the message with `sessionId` arrived over,
     * without answering the message. A connection that cannot be found is
     * a fault in this server, so the message is refused naming it rather
     * than left waiting with no answer.
     */
    private closeConnectionWithoutAnswer(sessionId: string, callback: MessageReply): void
    {
        for (const connection of this.server.connections)
        {
            if (connection.id === sessionId)
            {
                connection.close();

                return;
            }
        }

        callback(LocalSmtpServer.replyError(451, `The local test server was told to drop the connection of session ${sessionId}, and could not find it`));
    }

    /**
     * Gives the refusal a case scheduled, or records the mail and accepts
     * it. A mail that cannot be parsed is refused with what the parser
     * said, so a test sees the failure rather than a mail it cannot read.
     */
    private async giveMessageAnswer(raw: Buffer, arrivedEnvelope: ArrivedEnvelope, callback: MessageReply): Promise<void>
    {
        const refusal = this.messageRefusalsToGive.shift();

        if (refusal !== undefined)
        {
            callback(LocalSmtpServer.replyError(refusal.responseCode, refusal.message));

            return;
        }

        try
        {
            const parsed = await simpleParser(raw, { keepCidLinks: true });
            const source = new TextDecoder("utf-8").decode(raw);

            this.receivedMails.push({
                ...arrivedEnvelope,
                source: source,
                headerFields: LocalSmtpServer.headerFieldsOf(source),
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

    /** What the session says of the message whose data has just arrived. */
    private static envelopeOf(session: SMTPServerSession): ArrivedEnvelope
    {
        const mailFrom = session.envelope.mailFrom;

        return {
            envelopeSender: mailFrom === false || mailFrom.address === "" ? null : mailFrom.address,
            envelopeRecipients: session.envelope.rcptTo.map((recipient) => recipient.address),
            loggedInAs: typeof session.user === "string" ? session.user : null,
            isEncrypted: session.secure,
        };
    }

    /**
     * The header fields at the top of `source`, which end at its first
     * empty line. A line that starts with a space or a tab continues the
     * field before it, so it is joined back onto that field's value.
     */
    private static headerFieldsOf(source: string): readonly ReceivedHeaderField[]
    {
        const headerEnd = source.indexOf("\r\n\r\n");
        const headerBlock = headerEnd === -1 ? source : source.slice(0, headerEnd);
        const fields: Array<{ name: string; value: string }> = [];

        for (const line of headerBlock.split("\r\n"))
        {
            const fieldBeingContinued = fields.at(-1);

            if ((line.startsWith(" ") || line.startsWith("\t")) && fieldBeingContinued !== undefined)
            {
                fieldBeingContinued.value = `${fieldBeingContinued.value}${line}`;
            }
            else
            {
                const colonPosition = line.indexOf(":");

                fields.push(colonPosition === -1
                    ? { name: line, value: "" }
                    : { name: line.slice(0, colonPosition), value: line.slice(colonPosition + 1) });
            }
        }

        return fields.map((field) => ({ name: field.name, value: field.value.trim() }));
    }

    /** Whether `isSatisfied()` held within `timeoutMs`, looked at every few milliseconds. */
    private static async pollUntil(isSatisfied: () => boolean, timeoutMs: number): Promise<boolean>
    {
        const deadline = performance.now() + timeoutMs;

        while (isSatisfied() === false)
        {
            if (performance.now() >= deadline)
            {
                return false;
            }

            await Bun.sleep(LocalSmtpServer.POLL_INTERVAL_MS);
        }

        return true;
    }
}

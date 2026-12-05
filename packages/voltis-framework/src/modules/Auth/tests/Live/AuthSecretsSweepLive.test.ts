import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { MailManager } from "@voltis/modules/Mail/MailManager";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { ReadAuthMail } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { ReceivedAuthMails } from "@voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import type { SignedInClientRequest } from "@voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { WorkerLogLine } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * The secrets sweep: every auth flow run once against the auth live app,
 * failing requests included, then everything the app wrote searched for
 * each secret the run used. A password, a password hash, a link, its
 * token, a code, a CSRF token or a session id that reached a log, a
 * table, an event or an answer would be readable there for as long as
 * it is kept, so each may appear only where it must: a hash in the users
 * and codes tables, a session's own CSRF token in its session row, a
 * link in the mail sent to its user.
 *
 * The app serves from a process of its own, with every log record
 * written at debug level, and its auth mail is queued, sent by a real
 * `queue:work` process to a mail server on `127.0.0.1`, and kept in the
 * mail history. Each case reads what the run left: the two processes'
 * logs, every row the test file's schema held at any point of the run, the
 * recorded auth events, and every answer the run was given.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_secrets_sweep" });

/** How long the run of every flow may take, which each case allows, since whichever case runs first pays for it. */
const SWEEP_TIMEOUT_MS: number = 120_000;

/** How long a mail queued by the run may take to reach the mail server, through the worker. */
const MAIL_WAIT_MS: number = 20_000;

/** The module that gives the run a route for each auth call the shared fixture module has none for. */
const HOSTILE_PROBE_FILES: readonly string[] = [
    "modules/HostileProbe/HostileProbeModule.ts",
    "modules/HostileProbe/Interface/Routes/hostile-probe.routes.ts",
];

/** The tables the run leaves in the test file's schema, each searched by a case of its own. */
const SCHEMA_TABLES: readonly string[] = [
    "email_verification_codes",
    "failed_jobs",
    "finished_jobs",
    "job_schedules",
    "jobs",
    "magic_login_links",
    "mail_history",
    "reset_tokens",
    "sessions",
    "users",
];

/** The tables that must hold password hashes: the users' own, and the codes', each code stored as a password hash. */
const TABLES_HOLDING_PASSWORD_HASHES: ReadonlySet<string> = new Set(["users", "email_verification_codes"]);

/** What a password hash begins with, for each algorithm the framework's hashing module can make one with. */
const PASSWORD_HASH_MARKERS: readonly string[] = ["$argon2", "$2b$", "$scrypt$", "$pbkdf2"];

/** The two processes whose logs are searched. */
const LOGGED_PROCESSES: readonly ProcessName[] = ["server", "worker"];

type ProcessName = "server" | "worker";

/** Every secret the run used, each as it was sent or received. */
type SweepSecrets = {
    readonly passwords: readonly string[];
    readonly passwordHashes: readonly string[];
    readonly sessionsInvalidatedStamps: readonly string[];
    readonly links: readonly string[];
    readonly linkTokens: readonly string[];

    /** Each code as the mail showed it, two groups of four joined by a hyphen. */
    readonly codes: readonly string[];

    /** Each CSRF token as an answer's `X-CSRF-Token` header carried it: a disguise of the session's token. */
    readonly handedOutCsrfTokens: readonly string[];

    /** Each CSRF token as a session row kept it, undisguised. */
    readonly storedCsrfTokens: readonly string[];

    /** Each session's id as the cookie carried it. */
    readonly sessionIds: readonly string[];

    /** Every address the run used, its old and new address and the one with no account included. */
    readonly emailAddresses: readonly string[];
};

/** One answer the run was given, by the step that asked for it. */
type RecordedAnswer = {
    readonly step: string;
    readonly status: number;
    readonly body: string;
};

/** Everything the run left, which the cases search. */
type SweepEvidence = {
    readonly secrets: SweepSecrets;
    readonly logs: Readonly<Record<ProcessName, string>>;
    readonly logRecords: Readonly<Record<ProcessName, readonly WorkerLogLine[]>>;
    readonly tableTexts: ReadonlyMap<string, string>;

    /** How many distinct rows each table of links and codes held at any read: each such row is deleted once used. */
    readonly linkAndCodeRowsSeen: Readonly<Record<"resetTokens" | "magicLinks" | "verificationCodes", number>>;
    readonly eventsText: string;
    readonly eventNames: readonly string[];
    readonly mailHistoryRowCount: number;
    readonly mailsReceived: number;
    readonly answers: readonly RecordedAnswer[];
    readonly unknownAddress: string;
};

/** A password made for the run, distinct from every other, of the shape a person would choose. */
function newPassword(): string
{
    return `Sweep-${randomBytes(9).toString("base64url")}-7!`;
}

/** The values of `candidates` that `text` holds, each once. */
function valuesFoundIn(text: string, candidates: readonly string[]): readonly string[]
{
    return [...new Set(candidates.filter((candidate) => candidate !== "" && text.includes(candidate)))];
}

/**
 * The codes of `codes` that `text` holds in any form a code is typed or
 * stored as: with or without its hyphen, in either letter case.
 */
function codesFoundIn(text: string, codes: readonly string[]): readonly string[]
{
    const lowerCaseText = text.toLowerCase();

    return codes.filter((code) =>
    {
        const lowerCaseCode = code.toLowerCase();

        return lowerCaseText.includes(lowerCaseCode) || lowerCaseText.includes(lowerCaseCode.replace("-", ""));
    });
}

/** The password, link, token and code values `text` holds, which none of the run's stores may. */
function credentialsFoundIn(text: string, secrets: SweepSecrets): readonly string[]
{
    return [
        ...valuesFoundIn(text, secrets.passwords),
        ...valuesFoundIn(text, secrets.links),
        ...valuesFoundIn(text, secrets.linkTokens),
        ...codesFoundIn(text, secrets.codes),
    ];
}

/** The password hashes `text` holds: any value the run stored, or what any hash begins with. */
function passwordHashesFoundIn(text: string, secrets: SweepSecrets): readonly string[]
{
    return [
        ...valuesFoundIn(text, secrets.passwordHashes),
        ...valuesFoundIn(text, PASSWORD_HASH_MARKERS),
    ];
}

/**
 * Drives every auth flow once over a socket, keeping each secret it
 * uses and each answer it is given. After every answer and every mail
 * it reads every row of every table in the test file's schema, so a row a
 * later step deletes, such as a link's before it is used or a session's
 * before its sign-out, is searched as it stood, and the password hashes,
 * stamps and stored CSRF tokens those rows held are kept as secrets.
 */
class EveryFlowRun
{
    public readonly answers: RecordedAnswer[] = [];

    private readonly passwords: string[] = [];
    private readonly passwordHashes = new Set<string>();
    private readonly sessionsInvalidatedStamps = new Set<string>();
    private readonly links: string[] = [];
    private readonly linkTokens: string[] = [];
    private readonly codes: string[] = [];
    private readonly handedOutCsrfTokens = new Set<string>();
    private readonly storedCsrfTokens = new Set<string>();
    private readonly sessionIds = new Set<string>();
    private readonly emailAddresses: string[] = [];
    private readonly rowsSeenByTable = new Map<string, Set<string>>();

    /** How many mails the run has read for each address it was sent to. */
    private readonly mailsReadByAddress = new Map<string, number>();

    public constructor(
        private readonly baseUrl: string,
        private readonly mailServer: LocalSmtpServer
    ) {}

    public newClient(): SignedInLiveClient
    {
        return new SignedInLiveClient({ baseUrl: this.baseUrl });
    }

    /** A password the run sends, kept for the search. */
    public usePassword(password: string): string
    {
        this.passwords.push(password);

        return password;
    }

    /** An address the run sends, kept for the search of the session rows. */
    public useEmailAddress(emailAddress: string): string
    {
        this.emailAddresses.push(emailAddress);

        return emailAddress;
    }

    /**
     * Sends one request and keeps what it handed out: the CSRF token its
     * answer carried, the session id the client then holds, and its
     * answer, then reads every table. The token route is asked first by
     * this method, not by the client, so the token it hands out is kept
     * too. A step answered with another status than `expectedStatus`
     * fails the run, naming the step.
     */
    public async send(
        client: SignedInLiveClient,
        step: string,
        method: string,
        path: string,
        expectedStatus: number,
        request: SignedInClientRequest = {}
    ): Promise<SessionLiveAnswer>
    {
        if (method !== "GET" && client.csrfToken === null)
        {
            this.keepHandedOut(client, await client.fetchCsrfToken());
        }

        const answer = await client.send(method, path, request);

        this.keepHandedOut(client, answer);
        await this.readEveryTable();
        this.answers.push({ step: step, status: answer.status, body: answer.body });

        if (answer.status !== expectedStatus)
        {
            throw new Error(`The step "${step}" was answered ${answer.status}, not ${expectedStatus}: ${answer.body.slice(0, 400)}`);
        }

        return answer;
    }

    /**
     * Waits for the next mail sent to `to` that the run has not read,
     * checks it is the kind the step expects, keeps its link, token or
     * code, and reads every table while the link or code it carries is
     * unused.
     */
    public async nextMail(kind: string, to: string): Promise<ReadAuthMail>
    {
        const alreadyRead = this.mailsReadByAddress.get(to) ?? 0;
        const mail = await ReceivedAuthMails.waitForNextSentTo(this.mailServer, to, { alreadyRead: alreadyRead, ceilingMs: MAIL_WAIT_MS });

        this.mailsReadByAddress.set(to, alreadyRead + 1);

        if (mail.kind !== kind)
        {
            throw new Error(`Expected a ${kind} mail to ${to}, and the mail server received a ${mail.kind} mail to it.`);
        }

        if (mail.link !== null && mail.token !== null)
        {
            this.links.push(mail.link);
            this.linkTokens.push(mail.token);
        }

        if (mail.code !== null)
        {
            this.codes.push(mail.code);
        }

        await this.readEveryTable();

        return mail;
    }

    /**
     * Reads every row of every table in the test file's schema, keeps each
     * row not seen before, and keeps as secrets the password hashes and
     * stamps a users row holds and the CSRF token a session row holds.
     */
    public async readEveryTable(): Promise<void>
    {
        const tables = await harness.adminExecute(
            "select table_name from information_schema.tables where table_schema = $1",
            [harness.schemaName]
        );

        for (const tableRow of tables.rows)
        {
            const tableName = String(tableRow["table_name"]);
            const rows = await harness.adminExecute(`select row_to_json(stored)::text as stored from ${harness.qualifiedName(tableName)} stored`);
            const rowsSeen = this.rowsSeenByTable.get(tableName) ?? new Set<string>();

            for (const row of rows.rows)
            {
                rowsSeen.add(String(row["stored"]));
            }

            this.rowsSeenByTable.set(tableName, rowsSeen);
        }

        this.keepStoredSecrets();
    }

    /** Every row each table has held at any read, as JSON text, one line a row. */
    public tableTexts(): ReadonlyMap<string, string>
    {
        return new Map([...this.rowsSeenByTable].map(([tableName, rowsSeen]) => [tableName, [...rowsSeen].join("\n")]));
    }

    /** How many distinct rows `tableName` has held at any read. */
    public rowsSeenIn(tableName: string): number
    {
        return this.rowsSeenByTable.get(tableName)?.size ?? 0;
    }

    /** How many mails the run has read, to every address. */
    public get mailsReceived(): number
    {
        return [...this.mailsReadByAddress.values()].reduce((total, readCount) => total + readCount, 0);
    }

    public secrets(): SweepSecrets
    {
        return {
            passwords: [...this.passwords],
            passwordHashes: [...this.passwordHashes],
            sessionsInvalidatedStamps: [...this.sessionsInvalidatedStamps],
            links: [...this.links],
            linkTokens: [...this.linkTokens],
            codes: [...this.codes],
            handedOutCsrfTokens: [...this.handedOutCsrfTokens],
            storedCsrfTokens: [...this.storedCsrfTokens],
            sessionIds: [...this.sessionIds],
            emailAddresses: [...this.emailAddresses],
        };
    }

    private keepHandedOut(client: SignedInLiveClient, answer: SessionLiveAnswer): void
    {
        const handedOutToken = answer.headers.get("X-CSRF-Token");

        if (handedOutToken !== null)
        {
            this.handedOutCsrfTokens.add(handedOutToken);
        }

        const cookie = client.cookie;

        if (cookie !== null)
        {
            this.sessionIds.add(cookie.slice(cookie.indexOf("=") + 1));
        }
    }

    private keepStoredSecrets(): void
    {
        for (const storedUser of this.rowsSeenByTable.get("users") ?? [])
        {
            const user: unknown = JSON.parse(storedUser);
            const passwordHash: unknown = Reflect.get(user as object, "password_hash");
            const stamp: unknown = Reflect.get(user as object, "sessions_invalidated_stamp");

            if (typeof passwordHash === "string")
            {
                this.passwordHashes.add(passwordHash);
            }

            if (typeof stamp === "string")
            {
                this.sessionsInvalidatedStamps.add(stamp);
            }
        }

        for (const storedSession of this.rowsSeenByTable.get("sessions") ?? [])
        {
            for (const storedToken of storedSession.matchAll(/"\$csrf_token":\s*"([A-Za-z0-9_-]+)"/gu))
            {
                if (storedToken[1] !== undefined)
                {
                    this.storedCsrfTokens.add(storedToken[1]);
                }
            }
        }
    }
}

/** The id a sign-up or an account's creation answered with. */
function idAnswered(answer: SessionLiveAnswer): string
{
    const answered: unknown = JSON.parse(answer.body);

    if (typeof answered !== "object" || answered === null || typeof Reflect.get(answered, "id") !== "string")
    {
        throw new Error(`Expected an answer naming an id, and got: ${answer.body}`);
    }

    return Reflect.get(answered, "id") as string;
}

/** The path and query of a link, as a browser opening it asks for them. */
function pathOf(link: string): string
{
    const address = new URL(link);

    return `${address.pathname}${address.search}`;
}

/** Waits until the failed jobs table holds `count` rows: the worker has given up on that many auth mails. */
async function waitForFailedJobs(count: number): Promise<void>
{
    await waitUntil(async () =>
    {
        const failedJobs = await harness.adminExecute(`select count(*)::int as failed_jobs from ${harness.qualifiedName("failed_jobs")}`);

        return failedJobs.rows[0]?.["failed_jobs"] === count;
    }, `the failed jobs table holds ${count} row(s)`, MAIL_WAIT_MS);
}

/** Signals a process to stop, as a deploy does, and waits for it to exit, so everything it logged has been written. */
async function stopGracefully(process: SubprocessApp): Promise<void>
{
    process.signal("SIGTERM");
    await process.waitForExit();
}

/**
 * Composes the auth live app with the hostile probe's routes, its auth
 * mail queued and the mail history on, boots it in this process to
 * install its tables, then serves it from a process of its own and
 * starts a worker beside it, each logging every record as a JSON line at
 * debug level, and runs every flow once: a sign-up and its verification
 * code, a sign-out, a write refused for the CSRF token of the session the
 * sign-out ended, two failed sign-ins, a sign-in, a reset link asked for,
 * opened on a page that fails and used, a magic link, a change of
 * address whose notice the worker could not send, an account made with
 * no password and its first-password link, signing in as that user and
 * stopping, a request that fails while signed in, a route the loader
 * never ran on, a magic link the worker could not send, and a delete.
 */
async function runEveryFlowOnce(): Promise<SweepEvidence>
{
    const mailServer = await LocalSmtpServer.start();
    const applicationName = "voltis-live-auth-secrets-sweep";
    const { app, application } = await AuthLiveApp.boot(harness, {
        applicationName: applicationName,
        mailer: mailServer.mailerConfig(),
        queuesMail: true,
        extraOverrides: {
            ...LiveApp.overridesAtTheirPaths(HOSTILE_PROBE_FILES, AuthLiveApp.OVERRIDES_BASE),
            "config/mail.ts": {
                inlineSource: MailLiveApp.mailConfigSource(LocalSmtpServer.MAILER_NAME, {
                    applicationName: applicationName,
                    mailers: { [LocalSmtpServer.MAILER_NAME]: mailServer.mailerConfig() },
                    history: { enabled: true },
                }),
            },
        },
    });

    await (await (await application.container.resolve(MailManager)).historyTableInstaller()).install();

    const server = await SubprocessApp.start(app.composedRoot, { env: QueueLiveApp.CONSOLE_LOGGING, readiness: { kind: "status-file" } });
    const worker = await QueueLiveApp.startWorker(app.composedRoot);
    const run = new EveryFlowRun(server.baseUrl, mailServer);
    const runMark = randomBytes(4).toString("hex");
    const adaAddress = run.useEmailAddress(`ada-${runMark}@example.test`);
    const adaNewAddress = run.useEmailAddress(`ada.new-${runMark}@example.test`);
    const graceAddress = run.useEmailAddress(`grace-${runMark}@example.test`);
    const unknownAddress = run.useEmailAddress(`nobody-${runMark}@example.test`);
    const adaFirstPassword = run.usePassword(newPassword());
    const adaResetPassword = run.usePassword(newPassword());
    const graceFirstPassword = run.usePassword(newPassword());

    // Sign-up, which sends a verification code, typed in by the user.
    const ada = run.newClient();

    await run.send(ada, "sign-up", "POST", "/hostile/sign-up", 201, {
        json: { email: adaAddress, password: adaFirstPassword, firstName: "Ada" },
    });


    const verificationMail = await run.nextMail("email-verification", adaAddress);

    await run.send(ada, "verification code typed in", "POST", "/hostile/email/verify", 204, { json: { code: verificationMail.code } });
    await run.send(ada, "the signed-in user read whole", "GET", "/hostile/me", 200);

    // Sign-out, a write refused for the token of the session it ended, two failed sign-ins and a sign-in.
    await run.send(ada, "sign-out", "POST", "/sign-out", 204);
    await run.send(ada, "write refused for the token of the session the sign-out ended", "POST", "/sign-out", 403);

    const guest = run.newClient();

    await run.send(guest, "failed sign-in with a wrong password", "POST", "/sign-in", 422, {
        json: { email: adaAddress, password: run.usePassword(newPassword()) },
    });
    await run.send(guest, "failed sign-in with an address that has no account", "POST", "/sign-in", 422, {
        json: { email: unknownAddress, password: run.usePassword(newPassword()) },
    });
    await run.send(run.newClient(), "sign-in", "POST", "/sign-in", 200, { json: { email: adaAddress, password: adaFirstPassword } });

    // A reset link: asked for, opened on a page that fails, then used.
    await run.send(run.newClient(), "reset link asked for", "POST", "/password/forgot", 204, { json: { email: adaAddress } });

    const resetMail = await run.nextMail("password-reset", adaAddress);

    if (resetMail.link === null)
    {
        throw new Error("The reset mail carried no link.");
    }

    await run.send(run.newClient(), "reset link opened on a page that fails", "GET", pathOf(resetMail.link), 500);
    await run.send(run.newClient(), "reset link used", "POST", "/hostile/password/reset", 204, {
        json: { token: resetMail.token, password: adaResetPassword },
    });

    // A magic link, then a change of address, from a session signed in with the new password.
    const adaAgain = run.newClient();

    await run.send(adaAgain, "sign-in after the reset", "POST", "/sign-in", 200, { json: { email: adaAddress, password: adaResetPassword } });
    await run.send(run.newClient(), "magic link asked for", "POST", "/hostile/sign-in/link", 204, { json: { email: adaAddress } });

    const magicLinkMail = await run.nextMail("magic-link", adaAddress);

    await run.send(run.newClient(), "magic link used", "POST", "/hostile/sign-in/link/use", 200, { json: { token: magicLinkMail.token } });
    await run.send(adaAgain, "change of address asked for", "POST", "/hostile/email/change", 200, {
        json: { email: adaNewAddress, currentPassword: adaResetPassword },
    });

    const changeCodeMail = await run.nextMail("email-change-code", adaNewAddress);

    // The mail server refuses the old address, so the notice of the change
    // fails in the worker, and what the worker logs about it is searched too.
    mailServer.refuseRecipient(adaAddress);
    await run.send(adaAgain, "change of address confirmed", "POST", "/hostile/email/change/confirm", 200, { json: { code: changeCodeMail.code } });
    await waitForFailedJobs(1);

    // An account made with no password, set through its first-password link.
    const graceId = idAnswered(await run.send(adaAgain, "account made with no password", "POST", "/hostile/users", 201, {
        json: { email: graceAddress, firstName: "Grace" },
    }));
    const firstPasswordMail = await run.nextMail("first-password", graceAddress);

    await run.send(run.newClient(), "first password set", "POST", "/hostile/password/reset", 204, {
        json: { token: firstPasswordMail.token, password: graceFirstPassword },
    });

    // Signing in as another user, and stopping.
    await run.send(adaAgain, "impersonation started", "POST", "/hostile/impersonation", 200, { json: { userId: graceId } });
    await run.send(adaAgain, "the impersonated user read whole", "GET", "/hostile/me", 200);
    await run.send(adaAgain, "impersonation stopped", "POST", "/hostile/impersonation/stop", 204);

    // Two requests that fail on the server: one while signed in, carrying
    // a password, and one on a route the loader never ran on.
    await run.send(adaAgain, "request failing while signed in", "POST", "/hostile/explode", 500, {
        json: { password: adaResetPassword, note: "sent with the request that fails" },
    });
    await run.send(run.newClient(), "route the loader never ran on", "GET", "/hostile/no-loader", 500);

    // A link the worker could not send: the mail server refuses its recipient.
    mailServer.refuseRecipient(graceAddress);
    await run.send(run.newClient(), "magic link the mail server refuses", "POST", "/hostile/sign-in/link", 204, { json: { email: graceAddress } });
    await waitForFailedJobs(2);

    // A delete, once every mail the run asked for has been handled.
    await run.send(adaAgain, "user deleted", "POST", "/hostile/users/delete", 200, { json: { userId: graceId } });

    await stopGracefully(server);
    await stopGracefully(worker);
    await run.readEveryTable();

    const eventsText = readFileSync(app.eventsFile, "utf-8");

    return {
        secrets: run.secrets(),
        logs: {
            server: `${server.standardOutput}\n${server.standardError}`,
            worker: `${worker.standardOutput}\n${worker.standardError}`,
        },
        logRecords: { server: QueueLiveApp.logLinesOf(server), worker: QueueLiveApp.logLinesOf(worker) },
        tableTexts: run.tableTexts(),
        linkAndCodeRowsSeen: {
            resetTokens: run.rowsSeenIn("reset_tokens"),
            magicLinks: run.rowsSeenIn("magic_login_links"),
            verificationCodes: run.rowsSeenIn("email_verification_codes"),
        },
        eventsText: eventsText,
        eventNames: AuthLiveApp.eventsIn(app.eventsFile).map((event) => event.name),
        mailHistoryRowCount: (await MailLiveApp.historyRowsOf(harness)).length,
        mailsReceived: run.mailsReceived,
        answers: run.answers,
        unknownAddress: unknownAddress,
    };
}

/**
 * The run, made once by whichever case asks first and read by every
 * case after it. Everything a case reads is kept in memory, so the
 * per-case teardown, which stops the processes and removes the composed
 * app, takes nothing a later case needs.
 */
let sweepEvidence: Promise<SweepEvidence> | null = null;

function whatTheRunLeft(): Promise<SweepEvidence>
{
    sweepEvidence ??= runEveryFlowOnce();

    return sweepEvidence;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("every auth flow run once, then everything the app wrote searched for the secrets it used", () =>
{
    // Registered first, so the server and the worker serving from the
    // composed root are killed before LiveApp's teardown removes it.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("what the run had to look for and to look in", () =>
    {
        liveTest("the run used every kind of secret, so each search below looks for something", async () =>
        {
            const { secrets } = await whatTheRunLeft();

            expect({
                passwords: secrets.passwords.length,
                passwordHashes: secrets.passwordHashes.length >= 3,
                links: secrets.links.length,
                linkTokens: secrets.linkTokens.length,
                codes: secrets.codes.length,
                handedOutCsrfTokens: secrets.handedOutCsrfTokens.length >= 10,
                storedCsrfTokens: secrets.storedCsrfTokens.length >= 3,
                sessionIds: secrets.sessionIds.length >= 5,
            }).toEqual({
                passwords: 5,
                passwordHashes: true,
                links: 3,
                linkTokens: 3,
                codes: 2,
                handedOutCsrfTokens: true,
                storedCsrfTokens: true,
                sessionIds: true,
            });
        }, SWEEP_TIMEOUT_MS);

        liveTest("the tables were read while each link and code was still unused, so one stored as it was sent would have been found", async () =>
        {
            const { linkAndCodeRowsSeen } = await whatTheRunLeft();

            // The reset link and the first-password link share the reset tokens table.
            expect(linkAndCodeRowsSeen.resetTokens).toBeGreaterThanOrEqual(2);
            expect(linkAndCodeRowsSeen.magicLinks).toBeGreaterThanOrEqual(1);
            expect(linkAndCodeRowsSeen.verificationCodes).toBeGreaterThanOrEqual(2);
        }, SWEEP_TIMEOUT_MS);

        liveTest("the password-hash search finds the hashes the users table and the codes table must keep, so finding none elsewhere means none is there", async () =>
        {
            const run = await whatTheRunLeft();

            expect(passwordHashesFoundIn(run.tableTexts.get("users") ?? "", run.secrets)).toContain("$argon2");
            expect(passwordHashesFoundIn(run.tableTexts.get("email_verification_codes") ?? "", run.secrets)).toContain("$argon2");
        }, SWEEP_TIMEOUT_MS);

        liveTest("the run left something in each place searched: a record in the logs for each refusal, failure and mail, every table it uses, an event for each flow, and a history row for each mail", async () =>
        {
            const run = await whatTheRunLeft();

            expect(run.logRecords.server.some((record) => record.context["code"] === "csrf_token_mismatch")).toBe(true);
            expect(run.logRecords.server.filter((record) => record.channel === "Auth")).toHaveLength(4);
            expect(run.logRecords.server.filter((record) => record.message.startsWith("Unhandled exception on "))).toHaveLength(3);
            expect(run.logRecords.worker.filter((record) => record.message === "Job 'SendAuthMailJob' started.")).toHaveLength(run.mailsReceived + 2);
            expect([...run.tableTexts.keys()].sort()).toEqual([...SCHEMA_TABLES].sort());
            expect(new Set(run.eventNames)).toEqual(new Set([
                "UserCreatedEvent",
                "UserSignedInEvent",
                "EmailVerifiedEvent",
                "UserSignedOutEvent",
                "SignInFailedEvent",
                "PasswordResetRequestedEvent",
                "PasswordChangedEvent",
                "EmailChangeRequestedEvent",
                "EmailChangedEvent",
                "ImpersonationStartedEvent",
                "ImpersonationEndedEvent",
                "UserDeletedEvent",
            ]));
            // One row for each mail the server accepted, and one for each of the two it refused.
            expect(run.mailHistoryRowCount).toBe(run.mailsReceived + 2);
        }, SWEEP_TIMEOUT_MS);
    });

    describe("the logs", () =>
    {
        liveTest.each([...LOGGED_PROCESSES])("the %s's log holds no password the run used, the one a failing request carried included", async (processName) =>
        {
            const run = await whatTheRunLeft();

            expect(valuesFoundIn(run.logs[processName], run.secrets.passwords)).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest.each([...LOGGED_PROCESSES])("the %s's log holds no password hash, of those stored or any other", async (processName) =>
        {
            const run = await whatTheRunLeft();

            expect(passwordHashesFoundIn(run.logs[processName], run.secrets)).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest.each([...LOGGED_PROCESSES])("the %s's log holds no link, link token or code the run was mailed", async (processName) =>
        {
            const run = await whatTheRunLeft();

            expect(credentialsFoundIn(run.logs[processName], run.secrets)).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest.each([...LOGGED_PROCESSES])("the %s's log holds no CSRF token, handed out or stored, and no session id as the cookie carried it", async (processName) =>
        {
            const run = await whatTheRunLeft();

            expect([
                ...valuesFoundIn(run.logs[processName], run.secrets.handedOutCsrfTokens),
                ...valuesFoundIn(run.logs[processName], run.secrets.storedCsrfTokens),
                ...valuesFoundIn(run.logs[processName], run.secrets.sessionIds),
            ]).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest.each([...LOGGED_PROCESSES])("the %s's records on the Auth channel name no address the run used", async (processName) =>
        {
            const run = await whatTheRunLeft();
            const authRecords = run.logRecords[processName].filter((record) => record.channel === "Auth").map((record) => JSON.stringify(record));

            expect(authRecords.filter((record) => valuesFoundIn(record, run.secrets.emailAddresses).length > 0)).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest("a link opened on a page that fails is named in the server's error record with its token hidden", async () =>
        {
            const run = await whatTheRunLeft();
            const pageFailure = run.logRecords.server.find((record) => record.message.startsWith("Unhandled exception on GET /reset-password"));

            expect(pageFailure?.context["url"]).toBe("/reset-password?token=[hidden]");
        }, SWEEP_TIMEOUT_MS);

        liveTest("a route the loader never ran on fails with AuthNotStartedError in the server's log, and the client is told only that the server failed", async () =>
        {
            const run = await whatTheRunLeft();
            const failure = run.logRecords.server.find((record) => record.message === "Unhandled exception on GET /hostile/no-loader");
            const answer = run.answers.find((recorded) => recorded.step === "route the loader never ran on");

            expect(JSON.stringify(failure?.context)).toContain("AuthNotStartedError");
            expect(answer?.status).toBe(500);
            expect(JSON.parse(answer?.body ?? "{}")).toMatchObject({ code: "internal_server_error", message: "500 Internal Server Error" });
            expect(answer?.body).not.toContain("AuthNotStarted");
            expect(answer?.body).not.toContain("HttpGroup");
        }, SWEEP_TIMEOUT_MS);
    });

    describe("the tables", () =>
    {
        liveTest.each([...SCHEMA_TABLES])("the %s table holds no password, link, link token, code, handed-out CSRF token or session id as the cookie carried it", async (tableName) =>
        {
            const run = await whatTheRunLeft();
            const tableText = run.tableTexts.get(tableName) ?? "";

            expect([
                ...credentialsFoundIn(tableText, run.secrets),
                ...valuesFoundIn(tableText, run.secrets.handedOutCsrfTokens),
                ...valuesFoundIn(tableText, run.secrets.sessionIds),
            ]).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest.each(SCHEMA_TABLES.filter((tableName) => tableName !== "sessions"))("the %s table holds no CSRF token a session row keeps", async (tableName) =>
        {
            const run = await whatTheRunLeft();

            expect(valuesFoundIn(run.tableTexts.get(tableName) ?? "", run.secrets.storedCsrfTokens)).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest.each(SCHEMA_TABLES.filter((tableName) => TABLES_HOLDING_PASSWORD_HASHES.has(tableName) === false))("the %s table holds no password hash", async (tableName) =>
        {
            const run = await whatTheRunLeft();

            expect(passwordHashesFoundIn(run.tableTexts.get(tableName) ?? "", run.secrets)).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest("the session rows hold no email address the run used", async () =>
        {
            const run = await whatTheRunLeft();

            expect(valuesFoundIn(run.tableTexts.get("sessions") ?? "", run.secrets.emailAddresses)).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest("the address of the sign-in that failed for having no account is in no log record and no table", async () =>
        {
            const run = await whatTheRunLeft();
            const stores = [run.logs.server, run.logs.worker, ...run.tableTexts.values()];

            expect(stores.filter((store) => store.includes(run.unknownAddress))).toEqual([]);
        }, SWEEP_TIMEOUT_MS);
    });

    describe("the recorded events and the answers", () =>
    {
        liveTest("the recorded auth events hold no password, password hash, link, link token, code, CSRF token or session id as the cookie carried it", async () =>
        {
            const run = await whatTheRunLeft();

            expect([
                ...credentialsFoundIn(run.eventsText, run.secrets),
                ...passwordHashesFoundIn(run.eventsText, run.secrets),
                ...valuesFoundIn(run.eventsText, run.secrets.handedOutCsrfTokens),
                ...valuesFoundIn(run.eventsText, run.secrets.storedCsrfTokens),
                ...valuesFoundIn(run.eventsText, run.secrets.sessionIds),
            ]).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest("no answer the run was given holds a password, a password hash, a sessions-invalidated stamp, a link, a link token or a code", async () =>
        {
            const run = await whatTheRunLeft();
            const answersHoldingSecrets = run.answers
                .map((answer) => ({
                    step: answer.step,
                    found: [
                        ...credentialsFoundIn(answer.body, run.secrets),
                        ...passwordHashesFoundIn(answer.body, run.secrets),
                        ...valuesFoundIn(answer.body, run.secrets.sessionsInvalidatedStamps),
                    ],
                }))
                .filter((answer) => answer.found.length > 0);

            expect(answersHoldingSecrets).toEqual([]);
        }, SWEEP_TIMEOUT_MS);

        liveTest("a request that fails while a user is signed in is answered with the bare 500, holding no stack and none of what the request carried", async () =>
        {
            const run = await whatTheRunLeft();
            const answer = run.answers.find((recorded) => recorded.step === "request failing while signed in");

            expect(answer?.status).toBe(500);
            expect(JSON.parse(answer?.body ?? "{}")).toMatchObject({ code: "internal_server_error", message: "500 Internal Server Error" });
            expect(answer?.body).not.toContain("failed while a user was signed in");
            expect(answer?.body).not.toMatch(/\bat \S+:\d+/u);
            expect(answer?.body).not.toContain("sent with the request that fails");
        }, SWEEP_TIMEOUT_MS);
    });
});

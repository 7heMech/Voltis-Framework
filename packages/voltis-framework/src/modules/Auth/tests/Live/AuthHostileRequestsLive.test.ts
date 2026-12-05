import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";

import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { BootedAuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { ReceivedAuthMails } from "@voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { SessionLiveBrowser } from "@voltis/modules/Testing/Internal/Session/SessionLiveBrowser";

/**
 * Requests an attacker shapes, sent to the auth live app over a real
 * socket, with its users on real Postgres and its auth mail handed to a
 * mail server on `127.0.0.1`. The default suite pins each refusal over a
 * fake database and an in-memory mailer; this file shows what only the
 * assembled app can: that a page on another site cannot sign a visitor
 * in, that a forged `Host` reaches no link and no redirect, that hostile
 * addresses, names and values never reach Postgres or the mail server in
 * a form either would act on, that extra fields sent with a change of
 * address skip none of its proof, and that a request for a link is
 * answered the same whether the address has an account, whether that
 * account is verified or retired, and whether the mail server took the
 * mail: this file is the one place that answer is compared.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_hostile_requests" });
const store = new AuthLiveStore(harness);

/** The origin of `app.url` in the fixture app's `config/app.ts`, which every link and redirect is built on. */
const APPLICATION_ORIGIN: string = "http://127.0.0.1";

/** The host every forged header names. */
const FORGED_HOST: string = "evil.example";

/** The headers a request names another host in, each set to the forged one. */
const FORGED_HOST_HEADERS: Readonly<Record<string, string>> = {
    "Host": FORGED_HOST,
    "X-Forwarded-Host": FORGED_HOST,
    "X-Forwarded-Proto": "https",
    "Forwarded": `host=${FORGED_HOST};proto=https`,
};

/** The module that gives these cases a route for each auth call the shared fixture module has none for. */
const HOSTILE_PROBE_FILES: readonly string[] = [
    "modules/HostileProbe/HostileProbeModule.ts",
    "modules/HostileProbe/Interface/Routes/hostile-probe.routes.ts",
];

const PASSWORD: string = "correct horse battery staple";

/** Who asks for a page in a redirect case: a guest, or a user signed in whose address is not verified. */
type RedirectAsker = "guest" | "unverified user";

/** One request the auth middleware answers with a redirect, or none, and the page of the app it must lead to. */
type RedirectCase = {
    readonly label: string;
    readonly asker: RedirectAsker;
    readonly method: string;
    readonly path: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly status: number;

    /** The path the redirect leads to on `app.url`, or `null` for an answer that redirects nowhere. */
    readonly leadsTo: string | null;

    /** The page the redirect's own `next` names for after the sign-in, or `null` when it names none. */
    readonly nextAfterSignIn: string | null;
};

const REDIRECT_CASES: readonly RedirectCase[] = [
    {
        label: "a guest asking for a signed-in page, with next naming another site",
        asker: "guest",
        method: "GET",
        path: "/hostile/account?next=https://evil.example",
        headers: {},
        status: 303,
        leadsTo: "/sign-in",
        nextAfterSignIn: "/hostile/account?next=https://evil.example",
    },
    {
        label: "a guest asking for the verified-only page, with next naming another host",
        asker: "guest",
        method: "GET",
        path: "/hostile/verified-only?next=//evil.example/x",
        headers: {},
        status: 303,
        leadsTo: "/sign-in",
        nextAfterSignIn: "/hostile/verified-only?next=//evil.example/x",
    },
    {
        label: "a signed-in user asking for a guest-only page, with next and redirect naming another site",
        asker: "unverified user",
        method: "GET",
        path: "/hostile/guest-only?next=https://evil.example&redirect=https://evil.example",
        headers: {},
        status: 303,
        leadsTo: "/",
        nextAfterSignIn: null,
    },
    {
        label: "an unverified user asking for the verified-only page, with next naming another site",
        asker: "unverified user",
        method: "GET",
        path: "/hostile/verified-only?next=https://evil.example",
        headers: {},
        status: 303,
        leadsTo: "/verify-email",
        nextAfterSignIn: null,
    },
    {
        label: "a user signing out, with next and Referer naming another site",
        asker: "unverified user",
        method: "POST",
        path: "/sign-out?next=https://evil.example",
        headers: { "Referer": "https://evil.example/page" },
        status: 204,
        leadsTo: null,
        nextAfterSignIn: null,
    },
];

/** A sign-in body no form of the app's would send, which must be answered as any failed sign-in. */
const HOSTILE_SIGN_IN_BODIES: readonly (readonly [string, Readonly<Record<string, unknown>>])[] = [
    ["an address that is a list", { email: ["ada@example.test"], password: PASSWORD }],
    ["an address and a password that are query operators", { email: { $ne: null }, password: { $ne: null } }],
    // Postgres refuses a NUL in text, so this one would fail the statement if it reached it.
    ["an address holding a NUL", { email: "ada@example.test\x00", password: PASSWORD }],
    // A lone surrogate has no UTF-8 form, so the driver could not send it as it is.
    ["an address holding a lone surrogate", { email: "ada\uD800@example.test", password: PASSWORD }],
    ["an address of 300 bytes", { email: `${"a".repeat(64)}@${"b".repeat(229)}.test`, password: PASSWORD }],
    ["a password that is a number", { email: "ada@example.test", password: 12_345_678 }],
    ["a password that is null", { email: "ada@example.test", password: null }],
    ["a password that is a list", { email: "ada@example.test", password: [PASSWORD, PASSWORD] }],
    ["a password of 200 KB", { email: "ada@example.test", password: `${PASSWORD}${"x".repeat(200_000)}` }],
];

/** An address a sign-up form could be sent with that would add a header, a recipient or a control character to a mail. */
const HOSTILE_SIGN_UP_ADDRESSES: readonly (readonly [string, string])[] = [
    ["a line break and a Bcc header", "grace@example.test\r\nBcc: evil@example.test"],
    ["a bare line feed and a header of its own", "grace@example.test\nX-Injected: 1"],
    ["a space inside it", "grace hopper@example.test"],
    ["a NUL after it", "grace@example.test\x00"],
    ["angle brackets around it", "<grace@example.test>"],
    ["a second address after a comma", "grace@example.test, evil@example.test"],
    ["a second address after a semicolon", "grace@example.test;evil@example.test"],
    ["a domain literal followed by a line break", "grace@[127.0.0.1]\r\nBcc: evil@example.test"],
];

/** A known user's address with a second recipient added, as a request for a link could send it. */
const ADDRESSES_WITH_A_SECOND_RECIPIENT: readonly (readonly [string, string])[] = [
    ["a line break and a Bcc header", "ada@example.test\r\nBcc: evil@example.test"],
    ["a comma and a second address", "ada@example.test, evil@example.test"],
    ["a semicolon and a second address", "ada@example.test;evil@example.test"],
    ["a bare line feed and a second address", "ada@example.test\nevil@example.test"],
];

/** The two requests for a link a visitor can make for any address, by their route and the kind of mail each sends. */
const LINK_REQUESTS: readonly (readonly [string, string, string])[] = [
    ["a reset link", "/password/forgot", "password-reset"],
    ["a magic link", "/hostile/sign-in/link", "magic-link"],
];

/** How the account a request for a link names stands: its address verified, not verified, or the account retired. */
type AccountStanding = "verified" | "not verified" | "retired";

/**
 * A request for a link for an account, which must be answered as one
 * for an address with no account is, and what is sent and logged for
 * the account meanwhile.
 */
type OneAnswerCase = {
    readonly link: string;
    readonly path: string;
    readonly account: string;
    readonly standing: AccountStanding;
    readonly refusesUsersMail: boolean;

    /**
     * How many mails the mail server takes for the account: one only
     * when the link is sent and the server takes it.
     */
    readonly mailsTaken: number;

    /** The kind of each mail whose failed send the server logs. */
    readonly failedSendsLogged: readonly string[];
};

/** Each account a request for a link can name, for each link, beside the address with no account it is compared with. */
const ONE_ANSWER_CASES: readonly OneAnswerCase[] = [
    ...LINK_REQUESTS.flatMap(([link, path, mailKind]): OneAnswerCase[] => [
        {
            link: link,
            path: path,
            account: "an account whose mail the mail server takes",
            standing: "verified",
            refusesUsersMail: false,
            mailsTaken: 1,
            failedSendsLogged: [],
        },
        {
            link: link,
            path: path,
            account: "an account whose mail the mail server refuses",
            standing: "verified",
            refusesUsersMail: true,
            mailsTaken: 0,
            failedSendsLogged: [mailKind],
        },
        {
            link: link,
            path: path,
            account: "a retired account",
            standing: "retired",
            refusesUsersMail: false,
            mailsTaken: 0,
            failedSendsLogged: [],
        },
    ]),
    {
        link: "a magic link",
        path: "/hostile/sign-in/link",
        account: "an account whose address is not verified",
        standing: "not verified",
        refusesUsersMail: false,
        mailsTaken: 0,
        failedSendsLogged: [],
    },
];

/** Composes the auth live app with the hostile probe's routes and serves it, its auth mail sent inside each call through `mailServer`, or by the log mailer when there is none. */
async function serveApp(caseName: string, mailServer: LocalSmtpServer | null): Promise<BootedAuthLiveApp>
{
    return await AuthLiveApp.serve(harness, {
        applicationName: `voltis-live-auth-hostile-${caseName}`,
        mailer: mailServer === null ? null : mailServer.mailerConfig(),
        extraOverrides: LiveApp.overridesAtTheirPaths(HOSTILE_PROBE_FILES, AuthLiveApp.OVERRIDES_BASE),
    });
}

/** Signs a user up through the route that mails a verification code, types the code in, and answers the client holding their session. */
async function signUpVerified(booted: BootedAuthLiveApp, mailServer: LocalSmtpServer, emailAddress: string): Promise<SignedInLiveClient>
{
    const client = new SignedInLiveClient(booted.application);
    const signedUp = await client.send("POST", "/hostile/sign-up", { json: { email: emailAddress, password: PASSWORD, firstName: "Ada" } });

    requireStatus(signedUp, 201, `the sign-up of ${emailAddress}`);

    const verified = await client.send("POST", "/hostile/email/verify", {
        json: { code: ReceivedAuthMails.codeOf(ReceivedAuthMails.lastSentTo(mailServer.mails, emailAddress)) },
    });

    requireStatus(verified, 204, `the verification of ${emailAddress}`);

    return client;
}

/**
 * Makes the account at `emailAddress` through the `Auth` facade of the
 * app booted in this process, standing as `standing` says: its address
 * verified or not, or verified and then retired, as `Auth.deleteUser()`
 * leaves a user of a table with soft deletes.
 */
async function accountWithStanding(emailAddress: string, standing: AccountStanding): Promise<void>
{
    const userId = await AuthLiveApp.createUser({ email: emailAddress, password: PASSWORD, emailVerified: standing !== "not verified" });

    if (standing === "retired")
    {
        await Auth.deleteUser(userId);
    }
}

/** Fails a step of a case's set-up that was answered with another status than it needs, showing the answer. */
function requireStatus(answer: SessionLiveAnswer, status: number, step: string): void
{
    if (answer.status !== status)
    {
        throw new Error(`${step} was answered ${answer.status}, not ${status}: ${answer.body.slice(0, 400)}`);
    }
}

/** An answer as a visitor tells one from another: its status, its body without its request id, and the names of its headers. */
function shapeOf(answer: SessionLiveAnswer): { readonly status: number; readonly body: unknown; readonly headerNames: readonly string[] }
{
    return { ...SessionLiveApp.withoutRequestId(answer), headerNames: [...answer.headers.keys()].sort() };
}

/** The id of the users row whose address is `emailAddress`, as text. Fails when there is none. */
async function storedUserIdOf(emailAddress: string): Promise<string>
{
    const user = await store.userByEmail(emailAddress);

    if (user === null)
    {
        throw new Error(`No users row has the address ${emailAddress}.`);
    }

    return String(user["id"]);
}

/** What a change of address must leave alone until its code is typed: the address, its verified time and the stamp. */
async function addressStateOf(emailAddress: string): Promise<Readonly<Record<string, unknown>>>
{
    const user = await store.userByEmail(emailAddress);

    if (user === null)
    {
        throw new Error(`No users row has the address ${emailAddress}.`);
    }

    return {
        email: user["email"],
        emailVerifiedAt: String(user["email_verified_at"]),
        sessionsInvalidatedStamp: user["sessions_invalidated_stamp"],
    };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("hostile requests to the auth live app", () =>
{
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("a page on another site", () =>
    {
        liveTest("a sign-in form another site posts, marked cross-site by the browser, with the visitor's own token, signs the visitor in to nobody's account", async () =>
        {
            const booted = await serveApp("cross-site-sign-in", null);

            // The other site's owner signs up, to sign the visitor in to their own account.
            const { userId: malloryId } = await SignedInLiveClient.signedUp(booted.application, "mallory@example.test", PASSWORD);
            const visitor = new SignedInLiveClient(booted.application);
            const otherSitesPage = new SessionLiveBrowser(booted.application);

            await visitor.fetchCsrfToken();

            // The browser sends the visitor's cookie with the other site's post.
            otherSitesPage.cookie = visitor.cookie;

            const signedInBefore = AuthLiveApp.eventsIn(booted.app.eventsFile).filter((event) => event.name === "UserSignedInEvent").length;
            const sessionRowsBefore = await store.sessionCountOf(malloryId);
            const posted = await otherSitesPage.send("POST", "/sign-in", {
                body: JSON.stringify({ email: "mallory@example.test", password: PASSWORD }),
                headers: {
                    "Content-Type": "application/json",
                    "Sec-Fetch-Site": "cross-site",
                    "Origin": "https://evil.example",
                    ...(visitor.csrfToken !== null ? { "X-CSRF-Token": visitor.csrfToken } : {}),
                },
            });
            const visitorAfter = await visitor.send("GET", "/me");

            expect([posted.status, SessionLiveApp.errorCodeOf(posted)]).toEqual([403, "csrf_cross_site_request"]);
            expect(JSON.parse(visitorAfter.body)).toEqual({ user: null });
            expect(AuthLiveApp.eventsIn(booted.app.eventsFile).filter((event) => event.name === "UserSignedInEvent")).toHaveLength(signedInBefore);
            expect(await store.sessionCountOf(malloryId)).toBe(sessionRowsBefore);
        });
    });

    describe("a forged Host header", () =>
    {
        liveTest("a reset link asked for under a forged Host, X-Forwarded-Host and Forwarded is built on app.url, and no part of the mail as delivered names the forged host", async () =>
        {
            const mailServer = await LocalSmtpServer.start();
            const booted = await serveApp("forged-host", mailServer);

            await SignedInLiveClient.signedUp(booted.application, "ada@example.test", PASSWORD);

            const asked = await new SignedInLiveClient(booted.application).send("POST", "/password/forgot", {
                json: { email: "ada@example.test" },
                headers: { ...FORGED_HOST_HEADERS },
            });
            const [delivered] = mailServer.mails;

            if (delivered === undefined)
            {
                throw new Error("The reset link was asked for, and the mail server received no mail.");
            }

            expect(asked.status).toBe(204);
            expect(AuthMailReading.ofReceived(delivered).link).toStartWith(`${APPLICATION_ORIGIN}/reset-password?token=`);
            expect(delivered.source).not.toContain(FORGED_HOST);
        });
    });

    describe("the redirects auth answers with", () =>
    {
        liveTest.each([...REDIRECT_CASES])("$label, under a forged Host, is led to a page of the app's own on app.url", async ({ asker, method, path, headers, status, leadsTo, nextAfterSignIn }) =>
        {
            const booted = await serveApp("redirects", null);
            const client = asker === "guest"
                ? new SignedInLiveClient(booted.application)
                : (await SignedInLiveClient.signedUp(booted.application, "ada@example.test", PASSWORD)).client;

            const answered = await client.send(method, path, {
                headers: { "Accept": SessionLiveBrowser.BROWSER_PAGE_ACCEPT, ...FORGED_HOST_HEADERS, ...headers },
            });
            const location = answered.headers.get("Location");

            expect(answered.status).toBe(status);

            if (leadsTo === null)
            {
                expect(location).toBeNull();

                return;
            }

            const leadsToAddress = new URL(location ?? "");

            // The page asked for, path and query, kept for after the sign-in:
            // a path of the app's own, whatever its query names.
            expect([leadsToAddress.origin, leadsToAddress.pathname, leadsToAddress.searchParams.get("next")])
                .toEqual([APPLICATION_ORIGIN, leadsTo, nextAfterSignIn]);
        });
    });

    describe("hostile values", () =>
    {
        liveTest.each([...HOSTILE_SIGN_IN_BODIES])("a sign-in with %s is answered as a wrong password is, never with a 500 and never with a session", async (_label, hostileBody) =>
        {
            const booted = await serveApp("hostile-sign-in", null);

            await SignedInLiveClient.signedUp(booted.application, "ada@example.test", PASSWORD);

            const visitor = new SignedInLiveClient(booted.application);
            const wrongPassword = await visitor.send("POST", "/sign-in", { json: { email: "ada@example.test", password: `${PASSWORD}!` } });
            const hostile = await visitor.send("POST", "/sign-in", { json: hostileBody });
            const visitorAfter = await visitor.send("GET", "/me");

            expect(wrongPassword.status).toBe(422);
            expect(SessionLiveApp.withoutRequestId(hostile)).toEqual(SessionLiveApp.withoutRequestId(wrongPassword));
            expect(JSON.parse(visitorAfter.body)).toEqual({ user: null });
            expect(AuthLiveApp.eventsIn(booted.app.eventsFile).map((event) => event.name)).toEqual([
                "UserCreatedEvent",
                "UserSignedInEvent",
                "SignInFailedEvent",
                "SignInFailedEvent",
            ]);
        });

        liveTest.each([...HOSTILE_SIGN_UP_ADDRESSES])("a sign-up whose address holds %s makes no account, sends no mail, and is answered with a 500 that names nothing of the server", async (_label, hostileAddress) =>
        {
            const mailServer = await LocalSmtpServer.start();
            const booted = await serveApp("hostile-sign-up", mailServer);
            const logged = LiveApp.captureLogger();

            const signedUp = await new SignedInLiveClient(booted.application).send("POST", "/hostile/sign-up", {
                json: { email: hostileAddress, password: PASSWORD, firstName: "Grace" },
            });

            // The exception is reported as the request finishes, which can be just after its answer arrives.
            await waitUntil(
                () => logged.records().some((record) => record.message === "Unhandled exception on POST /hostile/sign-up"),
                "the server logged the refused sign-up"
            );

            const refusal = logged.records().find((record) => record.message === "Unhandled exception on POST /hostile/sign-up");

            expect(signedUp.status).toBe(500);
            // The server keeps why: Auth.createUser() refused the address.
            expect(refusal?.context["error"]).toBe(
                "Auth.createUser() cannot use what it was given: `email` must be an email address: ASCII text of at most 254 bytes that a mail server accepts."
            );
            expect(SessionLiveApp.withoutRequestId(signedUp).body).toEqual({ code: "internal_server_error", message: "500 Internal Server Error" });
            expect(await store.rowCount("users")).toBe(0);
            expect(mailServer.connectionsAccepted).toBe(0);
        });

        liveTest.each(LINK_REQUESTS.flatMap(([linkLabel, path]) =>
        {
            return ADDRESSES_WITH_A_SECOND_RECIPIENT.map(([addressLabel, address]) => [linkLabel, addressLabel, path, address] as const);
        }))("%s asked for with %s added to a user's address mails nobody", async (_linkLabel, _addressLabel, path, address) =>
        {
            const mailServer = await LocalSmtpServer.start();
            const booted = await serveApp("second-recipient", mailServer);

            await signUpVerified(booted, mailServer, "ada@example.test");

            const mailsBefore = mailServer.mails.length;
            const asked = await new SignedInLiveClient(booted.application).send("POST", path, { json: { email: address } });

            expect(asked.status).toBe(204);
            expect(mailServer.mails).toHaveLength(mailsBefore);
            expect(mailServer.mails.flatMap((mail) => mail.envelopeRecipients)).toEqual(["ada@example.test"]);
        });

        liveTest("a name holding markup and a header break reaches no auth email: no header and no body of either mail carries it, and each goes to the user's address alone", async () =>
        {
            const mailServer = await LocalSmtpServer.start();
            const booted = await serveApp("hostile-name", mailServer);
            const markupMark = "markupmark7d1";
            const headerBreakMark = "headermark4c2";

            const signedUp = await new SignedInLiveClient(booted.application).send("POST", "/hostile/sign-up", {
                json: {
                    email: "ada@example.test",
                    password: PASSWORD,
                    firstName: `<img src=x onerror=${markupMark}>`,
                    lastName: `${headerBreakMark}\r\nBcc: evil@example.test`,
                },
            });
            const asked = await new SignedInLiveClient(booted.application).send("POST", "/password/forgot", { json: { email: "ada@example.test" } });

            expect([signedUp.status, asked.status]).toEqual([201, 204]);
            expect(mailServer.mails.map((mail) => AuthMailReading.ofReceived(mail).kind)).toEqual(["email-verification", "password-reset"]);
            expect(mailServer.mails.flatMap((mail) => mail.envelopeRecipients)).toEqual(["ada@example.test", "ada@example.test"]);
            expect(mailServer.mails.filter((mail) => mail.source.includes(markupMark) || mail.source.includes(headerBreakMark) || mail.source.includes("evil@example.test"))).toEqual([]);
        });
    });

    describe("extra fields", () =>
    {
        liveTest("extra fields sent with a change of address skip none of its proof: nothing about either account changes until the code mailed to the new address alone is typed", async () =>
        {
            const mailServer = await LocalSmtpServer.start();
            const booted = await serveApp("change-extra-fields", mailServer);
            const ada = await signUpVerified(booted, mailServer, "ada@example.test");

            await signUpVerified(booted, mailServer, "bob@example.test");

            const bobId = await storedUserIdOf("bob@example.test");
            const adaBefore = await addressStateOf("ada@example.test");
            const bobBefore = await addressStateOf("bob@example.test");
            const mailsBefore = mailServer.mails.length;

            const requested = await ada.send("POST", "/hostile/email/change", {
                json: {
                    email: "ada.new@example.test",
                    currentPassword: PASSWORD,
                    emailVerified: true,
                    emailVerifiedAt: "2020-01-01T00:00:00Z",
                    confirmed: true,
                    skipConfirmation: true,
                    code: "ABCD-EFGH",
                    userId: bobId,
                    sessionsInvalidatedStamp: "chosen-by-the-request",
                },
            });

            expect([requested.status, JSON.parse(requested.body)]).toEqual([200, { outcome: "requested" }]);
            expect(await addressStateOf("ada@example.test")).toEqual(adaBefore);
            expect(await addressStateOf("bob@example.test")).toEqual(bobBefore);
            expect(JSON.parse((await ada.send("GET", "/me")).body).user.email).toBe("ada@example.test");
            expect(mailServer.mails.slice(mailsBefore).map((mail) => mail.envelopeRecipients)).toEqual([["ada.new@example.test"]]);

            const confirmed = await ada.send("POST", "/hostile/email/change/confirm", {
                json: { code: ReceivedAuthMails.codeOf(ReceivedAuthMails.lastSentTo(mailServer.mails, "ada.new@example.test")) },
            });

            expect([confirmed.status, JSON.parse(confirmed.body)]).toEqual([200, { email: "ada.new@example.test" }]);
        });
    });

    describe("one answer for every address", () =>
    {
        liveTest.each([...ONE_ANSWER_CASES])("$link is answered the same for $account as for an address with no account", async ({ path, standing, refusesUsersMail, mailsTaken, failedSendsLogged }) =>
        {
            const mailServer = await LocalSmtpServer.start();
            const booted = await serveApp("one-answer", mailServer);
            const logged = LiveApp.captureLogger();

            await accountWithStanding("ada@example.test", standing);

            if (refusesUsersMail)
            {
                mailServer.refuseRecipient("ada@example.test");
            }

            const forAccount = await new SignedInLiveClient(booted.application).send("POST", path, { json: { email: "ada@example.test" } });
            const forUnknownAddress = await new SignedInLiveClient(booted.application).send("POST", path, { json: { email: "nobody@example.test" } });
            const failedSends = logged.records().filter((record) => record.channel === "Auth" && record.level === LogLevel.ERROR);

            expect(shapeOf(forAccount)).toEqual(shapeOf(forUnknownAddress));
            // Each mail is sent inside its request, or the mail server
            // refused it there, which the server's log records.
            expect(mailServer.mails).toHaveLength(mailsTaken);
            expect(failedSends.map((record) => record.context["mailKind"])).toEqual([...failedSendsLogged]);
        });
    });
});

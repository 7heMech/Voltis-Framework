import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { EmailChangeReason } from "@voltis/modules/Auth/Enums/EmailChangeReason";
import { EmailChangeRequestOutcome } from "@voltis/modules/Auth/Enums/EmailChangeRequestOutcome";
import { EmailChangeResendOutcome } from "@voltis/modules/Auth/Enums/EmailChangeResendOutcome";
import { PendingEmailChangeCodeState } from "@voltis/modules/Auth/Enums/PendingEmailChangeCodeState";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { EmailTakenException } from "@voltis/modules/Auth/Exceptions/EmailTakenException";
import { IncorrectPasswordException } from "@voltis/modules/Auth/Exceptions/IncorrectPasswordException";
import { InvalidResetLinkException } from "@voltis/modules/Auth/Exceptions/InvalidResetLinkException";
import { InvalidVerificationCodeException } from "@voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { AuthLiveAppWithMailServer, RecordedAuthEvent } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { ReceivedAuthMails } from "@voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * The change of a signed-in user's own email address against real
 * Postgres, over a real socket, with each code and notice read out of
 * the mail a local mail server received. The default suite pins the
 * statements the change sends and scripts what Postgres answers; this
 * file shows what Postgres makes of them: the address in use stays
 * until the new one is proven, then moves in one row, verified, with
 * the user's other sessions and links ended; the `email` column's
 * `citext` comparison and its unique index decide every clash between
 * two accounts, letter case aside, including two changes to one address
 * made at once; a code works once, for five tries, and a change is
 * read as gone once it is older than `auth.emailChange.pendingExpiry`;
 * and the old address is told. The code and the notice sent on the
 * `sync` queue connection, and a send that fails there, are pinned by
 * the default suite's `RequestAuthEmailChange.test.ts`, and sent by
 * real workers in `AuthMailWorkersLive.test.ts`.
 *
 * Requests made at once are lined up behind a lock this file holds
 * (`AuthLiveStore.holdRowsOf()`), so a case sees them waiting before
 * any goes on. A change's age is moved through its row's own times.
 *
 * Runs only under the open gate (`bun run test:auth:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_email_change" });

/** Every user's password, made here; no real password is used. */
const PASSWORD = "correct horse battery staple";

const ONE_MINUTE_MS = Duration.ofMinutes(1).toMilliseconds();

/** How many wrong tries a code has, the fixture's setting left at its default. */
const MAX_ATTEMPTS = AuthSettings.DEFAULT_VERIFICATION_MAX_ATTEMPTS;

/** A minute longer than the wait before a user is sent another code for a change of address. */
const PAST_THE_GAP = Duration.ofMilliseconds(AuthSettings.DEFAULT_RESEND_AFTER_MS + ONE_MINUTE_MS);

/**
 * Codes the code's alphabet can make, one more than a code has tries, so
 * a case has as many wrong ones as it needs once the code it was sent is
 * left out: a typed text that could not be a code uses up no try.
 */
const POSSIBLE_CODES: readonly string[] = ["2222-2222", "3333-3333", "5555-5555", "6666-6666", "7777-7777", "8888-8888"];

/** A user signed in on a client of their own. */
type SignedInUser = {
    readonly id: string;
    readonly client: SignedInLiveClient;
};

/** Makes a user whose address is verified, as an admin page would, and signs them in on a client of their own. */
async function verifiedUserSignedIn(changeCase: AuthLiveAppWithMailServer, emailAddress: string): Promise<SignedInUser>
{
    const client = new SignedInLiveClient(changeCase.application);
    const created = await client.send("POST", "/users", {
        json: { email: emailAddress, password: PASSWORD, firstName: "Probe", emailVerified: true, signIn: true },
    });

    if (created.status !== 201)
    {
        throw new Error(`Making the user ${emailAddress} answered ${created.status}: ${created.body}`);
    }

    return { id: JSON.parse(created.body).id as string, client: client };
}

/** Asks for the signed-in user's address to change to `newEmailAddress`, and answers the code mailed there. */
async function changeCodeFor(changeCase: AuthLiveAppWithMailServer, user: SignedInUser, newEmailAddress: string): Promise<string>
{
    const { mail } = await ReceivedAuthMails.oneSentDuring(changeCase.mailServer, newEmailAddress, async () =>
        await user.client.send("POST", "/email/change", { json: { email: newEmailAddress, currentPassword: PASSWORD } })
    );

    return ReceivedAuthMails.codeOf(mail);
}

/** The address the signed-in user's session reads, or `null` for a guest. */
async function signedInEmailOf(client: SignedInLiveClient): Promise<string | null>
{
    return (await client.whoAmI()).user?.email ?? null;
}

/** The change of address that waits for the signed-in user, as the account page reads it, or `null`. */
async function pendingChangeOf(client: SignedInLiveClient): Promise<{ readonly email: string; readonly codeState: string } | null>
{
    return JSON.parse((await client.send("GET", "/email/change")).body).pending;
}

/** The `EmailChangedEvent`s the app has dispatched so far. */
function emailChangedEventsOf(changeCase: AuthLiveAppWithMailServer): readonly RecordedAuthEvent[]
{
    return AuthLiveApp.eventsIn(changeCase.app.eventsFile).filter((event) => event.name === "EmailChangedEvent");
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

describe("changing an email address, against Postgres", () =>
{
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("asking for a change", () =>
    {
        liveTest("needs the current password: a wrong one is refused on its field, and no change waits and no code is mailed", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-password");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const refused = await ada.client.send("POST", "/email/change", { json: { email: "ada.new@example.test", currentPassword: `${PASSWORD} wrong` } });

            expect(refused.status).toBe(422);
            expect(JSON.parse(refused.body).errors).toEqual({ currentPassword: [IncorrectPasswordException.MESSAGE] });
            expect(await changeCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.id)).toEqual([]);
            expect(ReceivedAuthMails.sentTo(changeCase.mailServer.mails, "ada.new@example.test")).toEqual([]);
            expect(await pendingChangeOf(ada.client)).toBeNull();
        });

        liveTest("changes nothing about the account until the new address is proven: no row holds it, and the old address signs in and the new one does not", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-waits");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");

            await changeCodeFor(changeCase, ada, "ada.new@example.test");

            expect(await changeCase.store.userByEmail("ada.new@example.test")).toBeNull();
            expect(await signedInEmailOf(ada.client)).toBe("ada@example.test");
            expect([
                await SignedInLiveClient.signsIn(changeCase.application, "ada@example.test", PASSWORD),
                await SignedInLiveClient.signsIn(changeCase.application, "ada.new@example.test", PASSWORD),
            ]).toEqual([true, false]);
            expect(await pendingChangeOf(ada.client)).toEqual(expect.objectContaining({ email: "ada.new@example.test", codeState: PendingEmailChangeCodeState.Usable }));
        });

        liveTest("to an address another account holds in other letter case is refused as taken, by the citext comparison, before any change waits", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-taken-case");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");

            await verifiedUserSignedIn(changeCase, "grace@example.test");

            const refused = await ada.client.send("POST", "/email/change", { json: { email: "GRACE@Example.Test", currentPassword: PASSWORD } });

            expect(refused.status).toBe(422);
            expect(JSON.parse(refused.body).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
            expect(await changeCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.id)).toEqual([]);
            expect(changeCase.mailServer.mails).toEqual([]);
        });
    });

    describe("confirming a change", () =>
    {
        liveTest("its code moves the account to the new address in its one row, verified and with a new sessions-invalidated stamp, and no row holds the old address", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-confirmed");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const [rowBefore] = await changeCase.store.rowsOfUser(AuthLiveTable.Users, ada.id);
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");
            const confirmed = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });
            const [rowAfter] = await changeCase.store.rowsOfUser(AuthLiveTable.Users, ada.id);

            expect([confirmed.status, JSON.parse(confirmed.body)]).toEqual([200, { id: ada.id, email: "ada.new@example.test" }]);
            expect(rowAfter?.["email"]).toBe("ada.new@example.test");
            expect(rowAfter?.["email_verified_at"]).not.toBeNull();
            expect(rowAfter?.["sessions_invalidated_stamp"]).not.toBe(rowBefore?.["sessions_invalidated_stamp"]);
            expect(await changeCase.store.userByEmail("ada@example.test")).toBeNull();
            expect(await changeCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.id)).toEqual([]);
        });

        liveTest("once it stands, the account signs in with the new address in any letter case, and not with the old one", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-signs-in");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");

            await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect([
                await SignedInLiveClient.signsIn(changeCase.application, "ada.new@example.test", PASSWORD),
                await SignedInLiveClient.signsIn(changeCase.application, "ADA.NEW@EXAMPLE.TEST", PASSWORD),
                await SignedInLiveClient.signsIn(changeCase.application, "ada@example.test", PASSWORD),
            ]).toEqual([true, true, false]);
        });

        liveTest("a reset link mailed to the old address before the change no longer works after it, since the change deleted the user's links", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-old-links");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const { mail: resetMail } = await ReceivedAuthMails.oneSentDuring(changeCase.mailServer, "ada@example.test", async () =>
                await new SignedInLiveClient(changeCase.application).send("POST", "/password/forgot", { json: { email: "ada@example.test" } })
            );
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");

            await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect(await changeCase.store.rowsOfUser(AuthLiveTable.ResetTokens, ada.id)).toEqual([]);

            const withOldLink = await new SignedInLiveClient(changeCase.application).send("POST", "/password/reset", {
                json: { token: ReceivedAuthMails.tokenOf(resetMail), password: `${PASSWORD} new` },
            });

            expect(withOldLink.status).toBe(422);
            expect(JSON.parse(withOldLink.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
        });

        liveTest("it revokes the user's other sessions, deleting their rows before they make another request, and the session that confirmed goes on at the new address", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-sessions");
            const adaOnLaptop = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const adaOnPhone = await SignedInLiveClient.signedIn(changeCase.application, "ada@example.test", PASSWORD);
            const code = await changeCodeFor(changeCase, adaOnLaptop, "ada.new@example.test");
            const sessionCountBefore = await changeCase.store.sessionCountOf(adaOnLaptop.id);

            await adaOnLaptop.client.send("POST", "/email/change/confirm", { json: { code: code } });

            // Counted before the phone's next request: the loader would end
            // that session by the stamp the change replaced alone, and hide
            // a revocation that deleted nothing.
            expect([sessionCountBefore, await changeCase.store.sessionCountOf(adaOnLaptop.id)]).toEqual([2, 1]);
            expect([await signedInEmailOf(adaOnLaptop.client), await signedInEmailOf(adaOnPhone)]).toEqual(["ada.new@example.test", null]);
        });

        liveTest("the old address, which had been verified, is sent one notice naming the new address, and the event says so", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-notice");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");
            const { mail: notice } = await ReceivedAuthMails.oneSentDuring(changeCase.mailServer, "ada@example.test", async () =>
                await ada.client.send("POST", "/email/change/confirm", { json: { code: code } })
            );

            expect([notice.kind, notice.newEmail]).toEqual([AuthMailKind.EmailChangeNotice, "ada.new@example.test"]);
            expect(emailChangedEventsOf(changeCase).map((event) => [
                String(event.fields["userId"]),
                event.fields["previousEmail"],
                event.fields["newEmail"],
                event.fields["reason"],
                event.fields["notifiesPreviousAddress"],
            ])).toEqual([[ada.id, "ada@example.test", "ada.new@example.test", EmailChangeReason.Confirmed, true]]);
        });

        liveTest("an old address that was never verified is sent no notice, since nobody proved it was theirs", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-no-notice");
            const { client, userId } = await SignedInLiveClient.signedUp(changeCase.application, "ada@example.test", PASSWORD);
            const ada: SignedInUser = { id: userId, client: client };
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");
            const confirmed = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect(confirmed.status).toBe(200);
            expect(ReceivedAuthMails.sentTo(changeCase.mailServer.mails, "ada@example.test")).toEqual([]);
            expect(emailChangedEventsOf(changeCase).map((event) => event.fields["notifiesPreviousAddress"])).toEqual([false]);
        });

        liveTest("the code that confirmed a change confirms nothing when sent again, and no second event or notice follows", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-replayed");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");
            const confirmed = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });
            const replayed = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect([confirmed.status, replayed.status]).toEqual([200, 422]);
            expect(JSON.parse(replayed.body).errors).toEqual({ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] });
            expect(emailChangedEventsOf(changeCase)).toHaveLength(1);
            expect(ReceivedAuthMails.sentTo(changeCase.mailServer.mails, "ada@example.test").map((mail) => mail.kind)).toEqual([AuthMailKind.EmailChangeNotice]);
        });
    });

    describe("a change's code, and how long a change waits", () =>
    {
        liveTest("wrong codes count their tries, and the right code still confirms while tries are left", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-tries-left");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");
            const wrongCodes = POSSIBLE_CODES.filter((guess) => guess !== code);

            for (const wrongCode of wrongCodes.slice(0, MAX_ATTEMPTS - 1))
            {
                await ada.client.send("POST", "/email/change/confirm", { json: { code: wrongCode } });
            }

            const [changeRow] = await changeCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.id);
            const confirmed = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect([changeRow?.["purpose"], changeRow?.["failed_attempts"]]).toEqual([VerificationCodePurpose.ProveNewAddress, MAX_ATTEMPTS - 1]);
            expect([confirmed.status, JSON.parse(confirmed.body).email]).toEqual([200, "ada.new@example.test"]);
        });

        liveTest("the last wrong try uses the code up: the right code is then refused, and the change still waits, read as no longer usable", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-used-up");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");
            const wrongCodes = POSSIBLE_CODES.filter((guess) => guess !== code);
            const answersToWrongCodes: SessionLiveAnswer[] = [];

            for (const wrongCode of wrongCodes.slice(0, MAX_ATTEMPTS))
            {
                answersToWrongCodes.push(await ada.client.send("POST", "/email/change/confirm", { json: { code: wrongCode } }));
            }

            const withRightCode = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect(answersToWrongCodes.map((answer) => JSON.parse(answer.body).errors)).toEqual([
                ...Array(MAX_ATTEMPTS - 1).fill({ code: [InvalidVerificationCodeException.WRONG_CODE_MESSAGE] }),
                { code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] },
            ]);
            expect(withRightCode.status).toBe(422);
            expect(JSON.parse(withRightCode.body).errors).toEqual({ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] });
            expect(await signedInEmailOf(ada.client)).toBe("ada@example.test");
            expect(await pendingChangeOf(ada.client)).toEqual(expect.objectContaining({ email: "ada.new@example.test", codeState: PendingEmailChangeCodeState.NoLongerUsable }));
        });

        liveTest("a change whose code was used up holds back a new code until the gap has passed by its row's times, and the new code then confirms", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-used-up-gap");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");

            for (const wrongCode of POSSIBLE_CODES.filter((guess) => guess !== code).slice(0, MAX_ATTEMPTS))
            {
                await ada.client.send("POST", "/email/change/confirm", { json: { code: wrongCode } });
            }

            const insideTheGap = await ada.client.send("POST", "/email/change/resend");

            expect(JSON.parse(insideTheGap.body).outcome).toBe(EmailChangeResendOutcome.TooSoon);
            expect(ReceivedAuthMails.sentTo(changeCase.mailServer.mails, "ada.new@example.test")).toHaveLength(1);

            await changeCase.store.ageRowsOf(AuthLiveTable.VerificationCodes, ada.id, ["created_at"], PAST_THE_GAP);

            const { mail } = await ReceivedAuthMails.oneSentDuring(changeCase.mailServer, "ada.new@example.test", async () =>
                await ada.client.send("POST", "/email/change/resend")
            );

            expect((await ada.client.send("POST", "/email/change/confirm", { json: { code: ReceivedAuthMails.codeOf(mail) } })).status).toBe(200);
        });

        liveTest("a cancelled change still holds back the code of the next change, to any address, until the gap has passed by its row's times", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-cancelled-gap");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");

            await changeCodeFor(changeCase, ada, "ada.typo@example.test");

            const cancelled = await ada.client.send("POST", "/email/change/cancel");
            const insideTheGap = await ada.client.send("POST", "/email/change", { json: { email: "ada.new@example.test", currentPassword: PASSWORD } });
            const [cancelledRow] = await changeCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.id);

            expect([cancelled.status, JSON.parse(insideTheGap.body).outcome]).toEqual([204, EmailChangeRequestOutcome.TooSoon]);
            expect([cancelledRow?.["purpose"], cancelledRow?.["email"], cancelledRow?.["code_hash"]]).toEqual([VerificationCodePurpose.CancelledAddressChange, null, null]);
            expect(await pendingChangeOf(ada.client)).toBeNull();
            expect(ReceivedAuthMails.sentTo(changeCase.mailServer.mails, "ada.new@example.test")).toEqual([]);

            await changeCase.store.ageRowsOf(AuthLiveTable.VerificationCodes, ada.id, ["created_at"], PAST_THE_GAP);

            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");

            expect((await ada.client.send("POST", "/email/change/confirm", { json: { code: code } })).status).toBe(200);
        });

        liveTest("a change asked for longer ago than auth.emailChange.pendingExpiry reads as none before any prune has run, and its code, not yet expired, confirms nothing", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-over-age");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "ada.new@example.test");

            // Only the change's own age moves: its code's expiry is still
            // ahead, so what refuses it is the age of the change.
            await changeCase.store.ageRowsOf(
                AuthLiveTable.VerificationCodes,
                ada.id,
                ["created_at"],
                Duration.ofMilliseconds(AuthSettings.DEFAULT_EMAIL_CHANGE_PENDING_EXPIRY_MS + ONE_MINUTE_MS)
            );

            const pending = await pendingChangeOf(ada.client);
            const confirmed = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect(pending).toBeNull();
            expect(confirmed.status).toBe(422);
            expect(JSON.parse(confirmed.body).errors).toEqual({ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] });
            // Read as gone, not removed: the row waits for the prune.
            expect(await changeCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.id)).toHaveLength(1);
            expect(await signedInEmailOf(ada.client)).toBe("ada@example.test");
        });
    });

    describe("two accounts and one address", () =>
    {
        liveTest("an address another account took between the request and the confirmation, in other letter case, is refused at the confirmation, and the change still waits", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-taken-meanwhile");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const code = await changeCodeFor(changeCase, ada, "shared@example.test");

            await verifiedUserSignedIn(changeCase, "SHARED@Example.Test");

            const confirmed = await ada.client.send("POST", "/email/change/confirm", { json: { code: code } });

            expect(confirmed.status).toBe(422);
            expect(JSON.parse(confirmed.body).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
            expect(await signedInEmailOf(ada.client)).toBe("ada@example.test");
            expect(await pendingChangeOf(ada.client)).toEqual(expect.objectContaining({ email: "shared@example.test", codeState: PendingEmailChangeCodeState.Usable }));
            expect(emailChangedEventsOf(changeCase)).toEqual([]);
        });

        liveTest("two changes to one address confirmed at once, each past the check that no other account holds it, are decided by the unique index: one stands and the other is refused as taken, with nothing changed", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-unique-index");
            const ada = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const grace = await verifiedUserSignedIn(changeCase, "grace@example.test");
            const adaCode = await changeCodeFor(changeCase, ada, "same@example.test");
            const graceCode = await changeCodeFor(changeCase, grace, "SAME@example.test");

            // Ada's confirmation writes the address, then waits behind this
            // hold to delete her codes, its transaction still open.
            const held = await changeCase.store.holdRowsOf(AuthLiveTable.VerificationCodes, ada.id);

            try
            {
                const adaConfirms = ada.client.send("POST", "/email/change/confirm", { json: { code: adaCode } });

                await held.waitForWaiters(changeCase.applicationName, 1);

                // Grace's check reads no other account holding the address,
                // since Ada's write is not yet committed, so her own write
                // waits on the index entry Ada's holds: the second waiter.
                const graceConfirms = grace.client.send("POST", "/email/change/confirm", { json: { code: graceCode } });
                const [adaAnswer, graceAnswer] = await held.releaseWhenAllWait(changeCase.applicationName, [adaConfirms, graceConfirms]);

                expect([adaAnswer?.status, adaAnswer === undefined ? null : JSON.parse(adaAnswer.body).email]).toEqual([200, "same@example.test"]);
                expect(graceAnswer?.status).toBe(422);
                expect(graceAnswer === undefined ? null : JSON.parse(graceAnswer.body).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
                expect(await signedInEmailOf(grace.client)).toBe("grace@example.test");
                expect(await pendingChangeOf(grace.client)).toEqual(expect.objectContaining({ email: "SAME@example.test", codeState: PendingEmailChangeCodeState.Usable }));
                expect(emailChangedEventsOf(changeCase).map((event) => String(event.fields["userId"]))).toEqual([ada.id]);
            }
            finally
            {
                await held.release();
            }
        });

        liveTest("one code typed in by two of the user's sessions at once, both waiting on the user's row, changes the address once: the other is refused, with one event and one notice", async () =>
        {
            const changeCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-change-two-sessions");
            const adaOnLaptop = await verifiedUserSignedIn(changeCase, "ada@example.test");
            const adaOnPhone = await SignedInLiveClient.signedIn(changeCase.application, "ada@example.test", PASSWORD);
            const code = await changeCodeFor(changeCase, adaOnLaptop, "ada.new@example.test");
            const held = await changeCase.store.holdRowsOf(AuthLiveTable.Users, adaOnLaptop.id);

            try
            {
                const answers = await held.releaseWhenAllWait(changeCase.applicationName, [
                    adaOnLaptop.client.send("POST", "/email/change/confirm", { json: { code: code } }),
                    adaOnPhone.send("POST", "/email/change/confirm", { json: { code: code } }),
                ]);
                const refusals = answers.filter((answer) => answer.status === 422);

                expect(answers.map((answer) => answer.status).sort()).toEqual([200, 422]);
                expect(refusals.map((refusal) => JSON.parse(refusal.body).errors)).toEqual([{ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] }]);
                expect(emailChangedEventsOf(changeCase)).toHaveLength(1);
                expect(ReceivedAuthMails.sentTo(changeCase.mailServer.mails, "ada@example.test").map((mail) => mail.kind)).toEqual([AuthMailKind.EmailChangeNotice]);
            }
            finally
            {
                await held.release();
            }
        });
    });
});

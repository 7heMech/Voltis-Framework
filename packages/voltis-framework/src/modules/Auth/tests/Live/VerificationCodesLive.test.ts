import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { VerificationCodeFormat } from "@voltis/modules/Auth/Codes/VerificationCodeFormat";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { VerificationCodeState } from "@voltis/modules/Auth/Enums/VerificationCodeState";
import { VerificationSendOutcome } from "@voltis/modules/Auth/Enums/VerificationSendOutcome";
import { InvalidVerificationCodeException } from "@voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { AuthLiveAppWithMailServer } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { ReceivedAuthMails } from "@voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import type { SignedUpLiveUser } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * The email verification code against real Postgres, over a real
 * socket, with each code read out of the mail a local mail server
 * received. The default suite pins the statements the code store
 * sends; only Postgres shows what they do: wrong guesses made at once
 * never pass the limit of five, since each is checked under the lock on
 * the user's row and counted in one statement; two requests for a code
 * at once make one; a code is the account's own, for its own address
 * and purpose, and works until its expiry by the database's clock; and
 * after a code's email could not be sent, the next code sent is the one
 * Postgres reads as usable.
 *
 * Requests made at once are lined up behind a lock this file holds on
 * the user's row (`AuthLiveStore.holdRowsOf()`), so a case sees them
 * waiting at that lock before any goes on. A code's age is moved
 * through its row's own times.
 *
 * Runs only under the open gate (`bun run test:auth:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_codes" });

/** Every user's password, made here; no real password is used. */
const PASSWORD = "correct horse battery staple";

/** A code as the mail shows it: two groups of four characters of the code's alphabet, with no look-alikes. */
const DISPLAYED_CODE_PATTERN = new RegExp(`^[${VerificationCodeFormat.ALPHABET}]{4}-[${VerificationCodeFormat.ALPHABET}]{4}$`, "u");

const ONE_MINUTE_MS = Duration.ofMinutes(1).toMilliseconds();

/** A minute longer than the wait before a user is sent another code. */
const PAST_THE_GAP = Duration.ofMilliseconds(AuthSettings.DEFAULT_RESEND_AFTER_MS + ONE_MINUTE_MS);

/** How many wrong tries a code has, the fixture's setting left at its default. */
const MAX_ATTEMPTS = AuthSettings.DEFAULT_VERIFICATION_MAX_ATTEMPTS;

/** Sends `request`, and answers the code carried by the one mail it had sent to `emailAddress`. */
async function codeMailedBy(codesCase: AuthLiveAppWithMailServer, emailAddress: string, request: () => Promise<SessionLiveAnswer>): Promise<string>
{
    const { mail } = await ReceivedAuthMails.oneSentDuring(codesCase.mailServer, emailAddress, request);

    return ReceivedAuthMails.codeOf(mail);
}

/** Has a verification code sent to the signed-in user at `emailAddress`, and answers the code its mail carried. */
async function verificationCodeFor(codesCase: AuthLiveAppWithMailServer, user: SignedUpLiveUser, emailAddress: string): Promise<string>
{
    return await codeMailedBy(codesCase, emailAddress, async () => await user.client.send("POST", "/email/verification-code"));
}

/**
 * Codes `count` in number that the code's alphabet can make and that are
 * not `sentCode`: a typed text that could not be a code uses up no try,
 * so a guess that is meant to count must be one that could.
 */
function wrongCodesBesides(sentCode: string, count: number): readonly string[]
{
    return [...VerificationCodeFormat.ALPHABET]
        .map((character) => `4444-44${character}${character}`)
        .filter((guess) => guess !== sentCode)
        .slice(0, count);
}

/** The message of the one error a refused code was answered with, on the `code` field. */
function codeErrorOf(answer: SessionLiveAnswer): unknown
{
    return JSON.parse(answer.body).errors?.code;
}

/** The address of the user's row and when it was verified, as the server holds it. */
async function addressStateOf(codesCase: AuthLiveAppWithMailServer, userId: string): Promise<readonly unknown[]>
{
    const [userRow] = await codesCase.store.rowsOfUser(AuthLiveTable.Users, userId);

    return [userRow?.["email"], userRow?.["email_verified_at"] !== null];
}

/** What the signed-in user's code status route answers: how their code stands, or `null`. */
async function codeStateOf(user: SignedUpLiveUser): Promise<unknown>
{
    return JSON.parse((await user.client.send("GET", "/email/verification-code")).body).status?.codeState ?? null;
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

describe("the email verification code, against Postgres", () =>
{
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("a code that is sent", () =>
    {
        liveTest("is mailed to the account's own address as eight characters with no look-alikes, and its row holds only a password hash of it", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-made");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const { result: sent, mail } = await ReceivedAuthMails.oneSentDuring(codesCase.mailServer, "ada@example.test", async () =>
                await ada.client.send("POST", "/email/verification-code")
            );
            const code = ReceivedAuthMails.codeOf(mail);
            const [codeRow] = await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.userId);
            const storedHash = String(codeRow?.["code_hash"]);

            expect(JSON.parse(sent.body).outcome).toBe(VerificationSendOutcome.Requested);
            expect([mail.kind, code]).toEqual([AuthMailKind.EmailVerification, expect.stringMatching(DISPLAYED_CODE_PATTERN)]);
            expect([codeRow?.["purpose"], codeRow?.["email"], codeRow?.["failed_attempts"]])
                .toEqual([VerificationCodePurpose.VerifyCurrentAddress, "ada@example.test", 0]);
            // A password hash is self-describing and salted: never the code, nor its digest.
            expect(storedHash.startsWith("$")).toBe(true);
            expect(storedHash.includes(code.replace("-", ""))).toBe(false);
        });

        liveTest("verifies the account's address once its signed-in user types it in, and its row is gone", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-verifies");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const code = await verificationCodeFor(codesCase, ada, "ada@example.test");
            const verified = await ada.client.send("POST", "/email/verify", { json: { code: code } });

            expect(verified.status).toBe(204);
            expect(await addressStateOf(codesCase, ada.userId)).toEqual(["ada@example.test", true]);
            expect(await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.userId)).toEqual([]);
            expect(AuthLiveApp.eventsIn(codesCase.app.eventsFile).filter((event) => event.name === "EmailVerifiedEvent").map((event) => String(event.fields["userId"])))
                .toEqual([ada.userId]);
        });

        liveTest("a user whose address is already verified is answered 204 for any code typed, and nothing about the account changes", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-already-verified");
            const client = new SignedInLiveClient(codesCase.application);
            const created = await client.send("POST", "/users", {
                json: { email: "ada@example.test", password: PASSWORD, firstName: "Ada", emailVerified: true, signIn: true },
            });
            const adaId = JSON.parse(created.body).id as string;
            const [rowBefore] = await codesCase.store.rowsOfUser(AuthLiveTable.Users, adaId);
            const typed = await client.send("POST", "/email/verify", { json: { code: "ZZZZ-ZZZZ" } });
            const askedForACode = await client.send("POST", "/email/verification-code");
            const [rowAfter] = await codesCase.store.rowsOfUser(AuthLiveTable.Users, adaId);

            expect(typed.status).toBe(204);
            expect(JSON.parse(askedForACode.body).outcome).toBe(VerificationSendOutcome.AlreadyVerified);
            expect(rowAfter).toEqual(rowBefore);
            expect(AuthLiveApp.eventsIn(codesCase.app.eventsFile).map((event) => event.name)).not.toContain("EmailVerifiedEvent");
            expect(ReceivedAuthMails.sentTo(codesCase.mailServer.mails, "ada@example.test")).toEqual([]);
        });
    });

    describe("a code is the account's own, for its own address and purpose", () =>
    {
        liveTest("one user's code verifies no other account, and uses up none of that account's tries", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-other-user");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const grace = await SignedInLiveClient.signedUp(codesCase.application, "grace@example.test", PASSWORD);
            const adaCode = await verificationCodeFor(codesCase, ada, "ada@example.test");

            await verificationCodeFor(codesCase, grace, "grace@example.test");

            const typedByGrace = await grace.client.send("POST", "/email/verify", { json: { code: adaCode } });
            const [adaRow] = await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.userId);
            const [graceRow] = await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, grace.userId);

            expect(typedByGrace.status).toBe(422);
            expect(codeErrorOf(typedByGrace)).toEqual([InvalidVerificationCodeException.WRONG_CODE_MESSAGE]);
            // The try counted against Grace's own code, which it was checked against.
            expect([adaRow?.["failed_attempts"], graceRow?.["failed_attempts"]]).toEqual([0, 1]);
            expect(await addressStateOf(codesCase, grace.userId)).toEqual(["grace@example.test", false]);
            expect((await ada.client.send("POST", "/email/verify", { json: { code: adaCode } })).status).toBe(204);
        });

        liveTest("a code mailed to an address the account has since moved away from verifies nothing, and verifies once the address is back", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-address");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const code = await verificationCodeFor(codesCase, ada, "ada@example.test");

            // Moved by the app's own SQL, which leaves the code in place:
            // what refuses it is the address its check compares.
            await codesCase.store.moveUserAddress(ada.userId, "ada-moved@example.test");

            const whileMoved = await ada.client.send("POST", "/email/verify", { json: { code: code } });
            const stateWhileMoved = await codeStateOf(ada);
            const [codeRow] = await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.userId);

            expect(whileMoved.status).toBe(422);
            expect(codeErrorOf(whileMoved)).toEqual([InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE]);
            // No code was found for the address, so no try was used.
            expect([stateWhileMoved, codeRow?.["failed_attempts"]]).toEqual([null, 0]);

            await codesCase.store.moveUserAddress(ada.userId, "ada@example.test");

            expect((await ada.client.send("POST", "/email/verify", { json: { code: code } })).status).toBe(204);
        });

        liveTest("a code mailed for a change of address does not pass as a verification code, and the change it was mailed for still confirms with it", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-change-as-verify");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);

            await verificationCodeFor(codesCase, ada, "ada@example.test");

            const changeCode = await codeMailedBy(codesCase, "ada.new@example.test", async () =>
                await ada.client.send("POST", "/email/change", { json: { email: "ada.new@example.test", currentPassword: PASSWORD } })
            );
            const asVerification = await ada.client.send("POST", "/email/verify", { json: { code: changeCode } });

            expect(asVerification.status).toBe(422);
            expect(codeErrorOf(asVerification)).toEqual([InvalidVerificationCodeException.WRONG_CODE_MESSAGE]);
            expect(await addressStateOf(codesCase, ada.userId)).toEqual(["ada@example.test", false]);

            const confirmed = await ada.client.send("POST", "/email/change/confirm", { json: { code: changeCode } });

            expect([confirmed.status, JSON.parse(confirmed.body).email]).toEqual([200, "ada.new@example.test"]);
        });

        liveTest("another user's verification code does not confirm a change of address, and uses up none of that user's tries", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-other-confirms");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const grace = await SignedInLiveClient.signedUp(codesCase.application, "grace@example.test", PASSWORD);
            const changeCode = await codeMailedBy(codesCase, "ada.new@example.test", async () =>
                await ada.client.send("POST", "/email/change", { json: { email: "ada.new@example.test", currentPassword: PASSWORD } })
            );
            const graceCode = await verificationCodeFor(codesCase, grace, "grace@example.test");
            const withGraceCode = await ada.client.send("POST", "/email/change/confirm", { json: { code: graceCode } });
            const [graceRow] = await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, grace.userId);
            const [adaChangeRow] = await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.userId);

            expect(withGraceCode.status).toBe(422);
            expect(codeErrorOf(withGraceCode)).toEqual([InvalidVerificationCodeException.WRONG_CODE_MESSAGE]);
            expect(await addressStateOf(codesCase, ada.userId)).toEqual(["ada@example.test", false]);
            // The try counted against Ada's own change, which it was checked against.
            expect([graceRow?.["failed_attempts"], adaChangeRow?.["purpose"], adaChangeRow?.["failed_attempts"]])
                .toEqual([0, VerificationCodePurpose.ProveNewAddress, 1]);
            expect((await ada.client.send("POST", "/email/change/confirm", { json: { code: changeCode } })).status).toBe(200);
        });

        liveTest("a code mailed to an address the change no longer names confirms nothing once another address was asked for, and the new address's code confirms", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-replaced-change");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const firstCode = await codeMailedBy(codesCase, "ada.first@example.test", async () =>
                await ada.client.send("POST", "/email/change", { json: { email: "ada.first@example.test", currentPassword: PASSWORD } })
            );

            await codesCase.store.ageRowsOf(AuthLiveTable.VerificationCodes, ada.userId, ["created_at"], PAST_THE_GAP);

            const secondCode = await codeMailedBy(codesCase, "ada.second@example.test", async () =>
                await ada.client.send("POST", "/email/change", { json: { email: "ada.second@example.test", currentPassword: PASSWORD } })
            );
            const withFirstCode = await ada.client.send("POST", "/email/change/confirm", { json: { code: firstCode } });

            expect(withFirstCode.status).toBe(422);
            expect(codeErrorOf(withFirstCode)).toEqual([InvalidVerificationCodeException.WRONG_CODE_MESSAGE]);
            expect(await addressStateOf(codesCase, ada.userId)).toEqual(["ada@example.test", false]);

            const withSecondCode = await ada.client.send("POST", "/email/change/confirm", { json: { code: secondCode } });

            expect([withSecondCode.status, JSON.parse(withSecondCode.body).email]).toEqual([200, "ada.second@example.test"]);
        });
    });

    describe("a code works for five tries and until its expiry, by the database's clock", () =>
    {
        liveTest("twelve wrong guesses at once, waiting on the user's row, are each checked in turn: four are told to try again and eight that a new code is needed, and the right code no longer works", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-twelve-guesses");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const code = await verificationCodeFor(codesCase, ada, "ada@example.test");
            const wrongCodes = wrongCodesBesides(code, 12);
            const held = await codesCase.store.holdRowsOf(AuthLiveTable.Users, ada.userId);
            let guesses: readonly Promise<SessionLiveAnswer>[] = [];

            try
            {
                guesses = wrongCodes.map(async (wrongCode) => await ada.client.send("POST", "/email/verify", { json: { code: wrongCode } }));

                // The app's pool has ten connections, so up to ten guesses
                // wait at the lock at once and the rest wait for a connection.
                await held.waitForWaiters(codesCase.applicationName, 8);
            }
            finally
            {
                await held.release();
            }

            const answers = await Promise.all(guesses);
            const messages = answers.map((answer) => String(JSON.parse(answer.body).errors?.code?.[0]));
            const [codeRow] = await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.userId);
            const withRightCode = await ada.client.send("POST", "/email/verify", { json: { code: code } });

            expect(wrongCodes).toHaveLength(12);
            expect(answers.map((answer) => answer.status)).toEqual(Array(12).fill(422));
            expect(messages.filter((message) => message === InvalidVerificationCodeException.WRONG_CODE_MESSAGE)).toHaveLength(MAX_ATTEMPTS - 1);
            expect(messages.filter((message) => message === InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE)).toHaveLength(12 - (MAX_ATTEMPTS - 1));
            // The count stopped at the limit: no check found the code once it was reached.
            expect(codeRow?.["failed_attempts"]).toBe(MAX_ATTEMPTS);
            expect(withRightCode.status).toBe(422);
            expect(codeErrorOf(withRightCode)).toEqual([InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE]);
            expect(await addressStateOf(codesCase, ada.userId)).toEqual(["ada@example.test", false]);
        });

        liveTest("a code that has had its last wrong try still holds back the next code, until the gap has passed by its row's times", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-used-up-gap");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const code = await verificationCodeFor(codesCase, ada, "ada@example.test");

            for (const wrongCode of wrongCodesBesides(code, MAX_ATTEMPTS))
            {
                await ada.client.send("POST", "/email/verify", { json: { code: wrongCode } });
            }

            const insideTheGap = await ada.client.send("POST", "/email/verification-code");

            expect(JSON.parse(insideTheGap.body).outcome).toBe(VerificationSendOutcome.TooSoon);
            expect(ReceivedAuthMails.sentTo(codesCase.mailServer.mails, "ada@example.test")).toHaveLength(1);

            await codesCase.store.ageRowsOf(AuthLiveTable.VerificationCodes, ada.userId, ["created_at"], PAST_THE_GAP);

            const newCode = await verificationCodeFor(codesCase, ada, "ada@example.test");

            expect((await ada.client.send("POST", "/email/verify", { json: { code: newCode } })).status).toBe(204);
        });

        liveTest.each([
            ["a minute before its expiry, reads as usable and verifies", Duration.ofMilliseconds(AuthSettings.DEFAULT_VERIFICATION_CODE_EXPIRY_MS - ONE_MINUTE_MS), VerificationCodeState.Usable, 204],
            ["a minute past its expiry, reads as no longer usable and verifies nothing", Duration.ofMilliseconds(AuthSettings.DEFAULT_VERIFICATION_CODE_EXPIRY_MS + ONE_MINUTE_MS), VerificationCodeState.NoLongerUsable, 422],
        ] as const)("a code whose row is aged to %s", async (_label, age, expectedState, expectedStatus) =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, `voltis-live-auth-codes-aged-${expectedStatus}`);
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const code = await verificationCodeFor(codesCase, ada, "ada@example.test");

            // Its expiry was written by the database's clock as the row
            // was made, so moving it back by `age` is that much time passing.
            await codesCase.store.ageRowsOf(AuthLiveTable.VerificationCodes, ada.userId, ["created_at", "expires_at"], age);

            const stateOfTheCode = await codeStateOf(ada);
            const typed = await ada.client.send("POST", "/email/verify", { json: { code: code } });

            expect([stateOfTheCode, typed.status]).toEqual([expectedState, expectedStatus]);
            expect(await addressStateOf(codesCase, ada.userId)).toEqual(["ada@example.test", expectedStatus === 204]);
        });
    });

    describe("two requests for a code at once, and a send that failed", () =>
    {
        liveTest("two requests for a code at once, both waiting on the user's row, make one code and send one mail: the second finds the first's code under the lock", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-two-sends");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);
            const held = await codesCase.store.holdRowsOf(AuthLiveTable.Users, ada.userId);

            try
            {
                // Both pass the read of the gap made before the lock, which
                // finds no code yet, and wait for the user's row.
                const answers = await held.releaseWhenAllWait(codesCase.applicationName, [
                    ada.client.send("POST", "/email/verification-code"),
                    ada.client.send("POST", "/email/verification-code"),
                ]);

                expect(answers.map((answer) => JSON.parse(answer.body).outcome).sort())
                    .toEqual([VerificationSendOutcome.Requested, VerificationSendOutcome.TooSoon]);
                expect(ReceivedAuthMails.sentTo(codesCase.mailServer.mails, "ada@example.test")).toHaveLength(1);
                expect(await codesCase.store.rowsOfUser(AuthLiveTable.VerificationCodes, ada.userId)).toHaveLength(1);
            }
            finally
            {
                await held.release();
            }
        });

        liveTest("after a code's email could not be sent, the code asked for next is the one Postgres reads as newest and usable", async () =>
        {
            const codesCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-codes-after-failed-send");
            const ada = await SignedInLiveClient.signedUp(codesCase.application, "ada@example.test", PASSWORD);

            codesCase.mailServer.refuseNextMessage();

            const failedSend = await ada.client.send("POST", "/email/verification-code");

            await verificationCodeFor(codesCase, ada, "ada@example.test");

            expect(JSON.parse(failedSend.body).outcome).toBe(VerificationSendOutcome.SendFailed);
            expect(await codeStateOf(ada)).toBe(VerificationCodeState.Usable);
        });
    });
});

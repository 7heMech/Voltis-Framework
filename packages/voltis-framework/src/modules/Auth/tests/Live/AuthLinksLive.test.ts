import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { FirstPasswordLinkOutcome } from "@voltis/modules/Auth/Enums/FirstPasswordLinkOutcome";
import { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { InvalidMagicLinkException } from "@voltis/modules/Auth/Exceptions/InvalidMagicLinkException";
import { InvalidResetLinkException } from "@voltis/modules/Auth/Exceptions/InvalidResetLinkException";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import type { Application } from "@voltis/modules/System/Application";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { AuthLiveAppWithMailServer } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { ReceivedAuthMails } from "@voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * The mailed links against real Postgres, over a real socket, with
 * each link read out of the mail a local mail server received: the
 * reset link, the first-password link and the magic link. The default
 * suite pins the statements the link store sends; only Postgres shows
 * what those statements do. A link works once, under requests made at
 * once, because one `DELETE … RETURNING` decides, after the lock on the
 * user's row; it works only for its own purpose, user and address, and
 * only until its expiry by the database's clock; two requests at once
 * for a link make one; and a link made and a link used at once never
 * deadlock, since every transaction takes the user's row first.
 *
 * Requests made at once are lined up behind a lock this file holds on
 * the user's row (`AuthLiveStore.holdRowsOf()`), so each case sees every
 * request waiting at that lock before any goes on: what they come to is
 * then decided by the database, never by the order they happened to
 * run in. A link's age is moved through its row's own times.
 *
 * Runs only under the open gate (`bun run test:auth:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_links" });

/** Every user's password, made here; no real password is used. */
const PASSWORD = "correct horse battery staple";

/** A password a case sets in place of {@link PASSWORD}. */
const NEW_PASSWORD = "a brand new horse battery";

/** The address auth builds every link on: the fixture's `app.url`, which names no port. */
const APP_URL_ORIGIN = "http://127.0.0.1";

const ONE_MINUTE_MS = Duration.ofMinutes(1).toMilliseconds();

/** A minute longer than the wait before a user is sent another link of a kind. */
const PAST_THE_GAP = Duration.ofMilliseconds(AuthSettings.DEFAULT_RESEND_AFTER_MS + ONE_MINUTE_MS);

/** How long a case that spawns queue workers may take. */
const WORKER_CASE_TIMEOUT_MS = 60_000;

/**
 * How many times the lock-order case sends a use and a make at once.
 * Each round lets either take the user's row first, so a transaction
 * that locked a link before the user's row would deadlock in about
 * half of them.
 */
const LOCK_ORDER_ROUNDS = 8;

/** One request with a JSON body from a guest of its own: a new client, with no session until it asks for its token. */
async function postAsGuest(application: Application, path: string, json: unknown): Promise<SessionLiveAnswer>
{
    return await new SignedInLiveClient(application).send("POST", path, { json: json });
}

/** Makes a user through the app's own route, as an admin page or a seeder would, and answers their id. */
async function madeUser(
    application: Application,
    emailAddress: string,
    options: { readonly hasPassword: boolean; readonly emailVerified: boolean }
): Promise<string>
{
    const created = await postAsGuest(application, "/users", {
        email: emailAddress,
        firstName: "Probe",
        emailVerified: options.emailVerified,
        ...(options.hasPassword ? { password: PASSWORD } : {}),
    });

    if (created.status !== 201)
    {
        throw new Error(`Making the user ${emailAddress} answered ${created.status}: ${created.body}`);
    }

    return JSON.parse(created.body).id as string;
}

/** Asks for a reset link for `emailAddress` as a guest, and answers the token its mail carried. */
async function resetTokenFor(linksCase: AuthLiveAppWithMailServer, emailAddress: string): Promise<string>
{
    const { mail } = await ReceivedAuthMails.oneSentDuring(linksCase.mailServer, emailAddress, async () =>
        await postAsGuest(linksCase.application, "/password/forgot", { email: emailAddress })
    );

    return ReceivedAuthMails.tokenOf(mail);
}

/** Asks for a magic link for `emailAddress` as a guest, and answers the token its mail carried. */
async function magicTokenFor(linksCase: AuthLiveAppWithMailServer, emailAddress: string): Promise<string>
{
    const { mail } = await ReceivedAuthMails.oneSentDuring(linksCase.mailServer, emailAddress, async () =>
        await postAsGuest(linksCase.application, "/magic-link/send", { email: emailAddress })
    );

    return ReceivedAuthMails.tokenOf(mail);
}

/** The id of the user `client`'s session is signed in as, or `null` for a guest. */
async function signedInIdOf(client: SignedInLiveClient): Promise<string | null>
{
    return (await client.whoAmI()).user?.id ?? null;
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

describe("auth's mailed links, against Postgres", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("what a reset link is made of", () =>
    {
        liveTest("a reset link's table holds only the SHA-512 of its 43-character token, never the token itself", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-made");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const { mail: resetMail } = await ReceivedAuthMails.oneSentDuring(linksCase.mailServer, "ada@example.test", async () =>
                await postAsGuest(linksCase.application, "/password/forgot", { email: "ada@example.test" })
            );
            const token = ReceivedAuthMails.tokenOf(resetMail);
            const [linkRow] = await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId);

            expect(resetMail.kind).toBe(AuthMailKind.PasswordReset);
            expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
            expect(linkRow?.["token_hash"]).toBe(Hasher.sha512(token));
            expect(Object.values(linkRow ?? {})).not.toContain(token);
        });

        liveTest("a token with one character changed sets no password, and the link it was copied from still works", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-tampered");

            await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });

            const token = await resetTokenFor(linksCase, "ada@example.test");
            const tamperedToken = `${token.startsWith("A") ? "B" : "A"}${token.slice(1)}`;
            const tampered = await postAsGuest(linksCase.application, "/password/reset", { token: tamperedToken, password: NEW_PASSWORD });

            expect(tampered.status).toBe(422);
            expect(JSON.parse(tampered.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
            expect(await SignedInLiveClient.signsIn(linksCase.application, "ada@example.test", PASSWORD)).toBe(true);
            expect((await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD })).status).toBe(204);
        });
    });

    describe("a reset link works once", () =>
    {
        liveTest("six requests that post one reset link's token at once, all past its lookup and waiting on the user's row, set one password: the DELETE … RETURNING of one of them alone finds the link", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-six-resets");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await resetTokenFor(linksCase, "ada@example.test");
            const passwords = [1, 2, 3, 4, 5, 6].map((number) => `${NEW_PASSWORD} ${number}`);
            const held = await linksCase.store.holdRowsOf(AuthLiveTable.Users, adaId);

            try
            {
                const answers = await held.releaseWhenAllWait(linksCase.applicationName, passwords.map(async (password) =>
                    await postAsGuest(linksCase.application, "/password/reset", { token: token, password: password })
                ));
                const refusals = answers.filter((answer) => answer.status === 422);
                const passwordsThatSignIn: string[] = [];

                for (const password of passwords)
                {
                    if (await SignedInLiveClient.signsIn(linksCase.application, "ada@example.test", password))
                    {
                        passwordsThatSignIn.push(password);
                    }
                }

                expect(answers.map((answer) => answer.status).sort()).toEqual([204, 422, 422, 422, 422, 422]);
                expect(refusals.map((refusal) => JSON.parse(refusal.body).errors)).toEqual(Array(5).fill({ token: [InvalidResetLinkException.MESSAGE] }));
                // The one password that signs in is the one the request answered 204 set.
                expect(passwordsThatSignIn).toEqual(passwords.filter((_password, index) => answers[index]?.status === 204));
                expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).toEqual([]);
            }
            finally
            {
                await held.release();
            }
        });

        liveTest("a reset link that was used is refused at its lookup, since the statement that used it deleted its row, and the password it set stands", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-used");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await resetTokenFor(linksCase, "ada@example.test");
            const used = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });

            expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).toEqual([]);

            const usedAgain = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: `${NEW_PASSWORD} again` });

            expect([used.status, usedAgain.status]).toEqual([204, 422]);
            expect(JSON.parse(usedAgain.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
            expect(await SignedInLiveClient.signsIn(linksCase.application, "ada@example.test", NEW_PASSWORD)).toBe(true);
        });

        liveTest("a reset through its link revokes the session the user had open, deleting its row before that session makes another request, and replaces the stamp it was made under", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-signs-out");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const adaOnLaptop = new SignedInLiveClient(linksCase.application);

            await adaOnLaptop.send("POST", "/sign-in", { json: { email: "ada@example.test", password: PASSWORD } });

            const [userRowBefore] = await linksCase.store.rowsOfUser(AuthLiveTable.Users, adaId);
            const sessionCountBefore = await linksCase.store.sessionCountOf(adaId);
            const token = await resetTokenFor(linksCase, "ada@example.test");
            const reset = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });
            const [userRowAfter] = await linksCase.store.rowsOfUser(AuthLiveTable.Users, adaId);

            expect([sessionCountBefore, reset.status]).toEqual([1, 204]);
            // Counted before the laptop's next request: the loader would end
            // that session by its stamp alone, and hide a revocation that
            // deleted nothing.
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.Sessions, adaId)).toEqual([]);
            expect(userRowAfter?.["sessions_invalidated_stamp"]).not.toBe(userRowBefore?.["sessions_invalidated_stamp"]);
            expect(await signedInIdOf(adaOnLaptop)).toBeNull();
        });
    });

    describe("a link expires by the database's clock", () =>
    {
        liveTest.each([
            ["a minute before its expiry, still works", Duration.ofMilliseconds(AuthSettings.DEFAULT_RESET_LINK_EXPIRY_MS - ONE_MINUTE_MS), 204],
            ["a minute past its expiry, is refused at its lookup", Duration.ofMilliseconds(AuthSettings.DEFAULT_RESET_LINK_EXPIRY_MS + ONE_MINUTE_MS), 422],
        ] as const)("a reset link whose row is aged to %s", async (_label, age, expectedStatus) =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, `voltis-live-auth-links-aged-${expectedStatus}`);
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await resetTokenFor(linksCase, "ada@example.test");

            // Its expiry was written by the database's clock as the row
            // was made, so moving it back by `age` is that much time passing.
            await linksCase.store.ageRowsOf(AuthLiveTable.ResetTokens, adaId, ["created_at", "expires_at"], age);

            const reset = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });

            expect(reset.status).toBe(expectedStatus);
            expect(await SignedInLiveClient.signsIn(linksCase.application, "ada@example.test", expectedStatus === 204 ? NEW_PASSWORD : PASSWORD)).toBe(true);
        });

        liveTest("a link that expires while its request waits for the user's row is refused by the DELETE that would use it, which judges the expiry again", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-expires-waiting");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await resetTokenFor(linksCase, "ada@example.test");
            const held = await linksCase.store.holdRowsOf(AuthLiveTable.Users, adaId);

            try
            {
                const reset = postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });

                // The request found the link usable at its lookup, and now
                // waits for the user's row; the link expires meanwhile.
                await held.waitForWaiters(linksCase.applicationName, 1);
                await linksCase.store.ageRowsOf(AuthLiveTable.ResetTokens, adaId, ["expires_at"], Duration.ofMilliseconds(AuthSettings.DEFAULT_RESET_LINK_EXPIRY_MS + ONE_MINUTE_MS));

                const [answer] = await held.releaseWhenAllWait(linksCase.applicationName, [reset]);

                expect(answer?.status).toBe(422);
                expect(answer === undefined ? null : JSON.parse(answer.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
                // Refused, not used: the expired row is still there for the prune.
                expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).toHaveLength(1);
                expect(await SignedInLiveClient.signsIn(linksCase.application, "ada@example.test", PASSWORD)).toBe(true);
            }
            finally
            {
                await held.release();
            }
        });
    });

    describe("a link works only for its own user and address", () =>
    {
        liveTest("a link mailed to an address the account has since moved away from is refused, its row kept, and works again once the address is back in any letter case", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-address");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await resetTokenFor(linksCase, "ada@example.test");

            // Moved by the app's own SQL, which leaves the link in place:
            // what refuses it is the address the DELETE compares.
            await linksCase.store.moveUserAddress(adaId, "ada-moved@example.test");

            const whileMoved = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });

            expect(whileMoved.status).toBe(422);
            expect(JSON.parse(whileMoved.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).toHaveLength(1);

            // The address columns compare without regard to letter case.
            await linksCase.store.moveUserAddress(adaId, "ADA@EXAMPLE.TEST");

            const onceBack = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });

            expect(onceBack.status).toBe(204);
            expect(await SignedInLiveClient.signsIn(linksCase.application, "ada@example.test", NEW_PASSWORD)).toBe(true);
        });

        liveTest("a retired user's reset link is refused, since the lock on the user's row leaves a retired user out, and the link is left unused", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-retired");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await resetTokenFor(linksCase, "ada@example.test");
            const hashBefore = (await linksCase.store.userByEmail("ada@example.test"))?.["password_hash"];

            await linksCase.store.retireUser(adaId);

            const reset = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });

            expect(reset.status).toBe(422);
            expect(JSON.parse(reset.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
            expect((await linksCase.store.userByEmail("ada@example.test"))?.["password_hash"]).toBe(hashBefore);
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).toHaveLength(1);
        });
    });

    describe("a link works only for its own purpose", () =>
    {
        liveTest("a reset link's token signs nobody in as a magic link, and still resets the password afterwards", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-reset-as-magic");

            await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });

            const token = await resetTokenFor(linksCase, "ada@example.test");
            const guest = new SignedInLiveClient(linksCase.application);
            const asMagicLink = await guest.send("POST", "/magic-link/use", { json: { token: token } });

            expect(asMagicLink.status).toBe(422);
            expect(JSON.parse(asMagicLink.body).errors).toEqual({ token: [InvalidMagicLinkException.MESSAGE] });
            expect(await signedInIdOf(guest)).toBeNull();
            expect((await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD })).status).toBe(204);
        });

        liveTest("a magic link's token resets no password, and still signs its user in afterwards", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-magic-as-reset");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await magicTokenFor(linksCase, "ada@example.test");
            const asResetLink = await postAsGuest(linksCase.application, "/password/reset", { token: token, password: NEW_PASSWORD });

            expect(asResetLink.status).toBe(422);
            expect(JSON.parse(asResetLink.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
            expect(await SignedInLiveClient.signsIn(linksCase.application, "ada@example.test", NEW_PASSWORD)).toBe(false);

            const arrivingByLink = new SignedInLiveClient(linksCase.application);

            expect((await arrivingByLink.send("POST", "/magic-link/use", { json: { token: token } })).status).toBe(200);
            expect(await signedInIdOf(arrivingByLink)).toBe(adaId);
        });

        liveTest("an account made with no password is mailed a first-password link on app.url's set-password page, which sets its first password", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-first-password");
            const graceId = await madeUser(linksCase.application, "grace@example.test", { hasPassword: false, emailVerified: true });
            const { result: sent, mail: firstPasswordMail } = await ReceivedAuthMails.oneSentDuring(linksCase.mailServer, "grace@example.test", async () =>
                await postAsGuest(linksCase.application, "/password/first-link", { userId: graceId })
            );
            const link = new URL(firstPasswordMail.link ?? "");
            const set = await postAsGuest(linksCase.application, "/password/reset", { token: ReceivedAuthMails.tokenOf(firstPasswordMail), password: NEW_PASSWORD });

            expect(JSON.parse(sent.body).outcome).toBe(FirstPasswordLinkOutcome.Requested);
            expect([firstPasswordMail.kind, link.origin, link.pathname]).toEqual([AuthMailKind.FirstPassword, APP_URL_ORIGIN, "/set-password"]);
            expect(set.status).toBe(204);
            expect(await SignedInLiveClient.signsIn(linksCase.application, "grace@example.test", NEW_PASSWORD)).toBe(true);
        });

        liveTest("a first-password link's token signs nobody in as a magic link, though the account's address is verified", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-first-as-magic");
            const graceId = await madeUser(linksCase.application, "grace@example.test", { hasPassword: false, emailVerified: true });
            const { mail: firstPasswordMail } = await ReceivedAuthMails.oneSentDuring(linksCase.mailServer, "grace@example.test", async () =>
                await postAsGuest(linksCase.application, "/password/first-link", { userId: graceId })
            );
            const guest = new SignedInLiveClient(linksCase.application);
            const asMagicLink = await guest.send("POST", "/magic-link/use", { json: { token: ReceivedAuthMails.tokenOf(firstPasswordMail) } });

            expect(asMagicLink.status).toBe(422);
            expect(JSON.parse(asMagicLink.body).errors).toEqual({ token: [InvalidMagicLinkException.MESSAGE] });
            expect(await signedInIdOf(guest)).toBeNull();
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, graceId)).toHaveLength(1);
        });
    });

    describe("a newer link, or a new password, ends the links before it", () =>
    {
        liveTest("a reset link stops working once a newer one is mailed, which deletes it, and the newer one works", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-newer");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const olderToken = await resetTokenFor(linksCase, "ada@example.test");

            await linksCase.store.ageRowsOf(AuthLiveTable.ResetTokens, adaId, ["created_at"], PAST_THE_GAP);

            const newerToken = await resetTokenFor(linksCase, "ada@example.test");
            const withOlder = await postAsGuest(linksCase.application, "/password/reset", { token: olderToken, password: NEW_PASSWORD });

            expect(withOlder.status).toBe(422);
            expect(JSON.parse(withOlder.body).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
            expect((await postAsGuest(linksCase.application, "/password/reset", { token: newerToken, password: NEW_PASSWORD })).status).toBe(204);
        });

        liveTest("a password set through a reset link deletes the user's magic link too, which then signs nobody in", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-magic-ended");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const magicToken = await magicTokenFor(linksCase, "ada@example.test");
            const resetToken = await resetTokenFor(linksCase, "ada@example.test");

            expect((await postAsGuest(linksCase.application, "/password/reset", { token: resetToken, password: NEW_PASSWORD })).status).toBe(204);
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.MagicLinks, adaId)).toEqual([]);

            const withMagicLink = await postAsGuest(linksCase.application, "/magic-link/use", { token: magicToken });

            expect(withMagicLink.status).toBe(422);
            expect(JSON.parse(withMagicLink.body).errors).toEqual({ token: [InvalidMagicLinkException.MESSAGE] });
        });
    });

    describe("a magic link", () =>
    {
        liveTest("is mailed only to an account whose address is verified: an account whose address is not is sent no mail, and no link is made for it", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-magic-verified");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: false });
            const graceId = await madeUser(linksCase.application, "grace@example.test", { hasPassword: true, emailVerified: true });

            await postAsGuest(linksCase.application, "/magic-link/send", { email: "ada@example.test" });
            await postAsGuest(linksCase.application, "/magic-link/send", { email: "grace@example.test" });

            // Each mail is sent inside its request, so Grace's having
            // arrived shows Ada's request had none sent.
            const graceMail = ReceivedAuthMails.lastSentTo(linksCase.mailServer.mails, "grace@example.test");
            const link = new URL(graceMail.link ?? "");

            expect(ReceivedAuthMails.sentTo(linksCase.mailServer.mails, "ada@example.test")).toEqual([]);
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.MagicLinks, adaId)).toEqual([]);
            expect([graceMail.kind, link.origin, link.pathname]).toEqual([AuthMailKind.MagicLink, APP_URL_ORIGIN, "/sign-in/link"]);
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.MagicLinks, graceId)).toHaveLength(1);
        });

        liveTest("six requests that post one magic link's token at once, all waiting on the user's row, sign one of them in: one sign-in and five failed sign-ins are reported", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-six-magic");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const token = await magicTokenFor(linksCase, "ada@example.test");
            const guests = [1, 2, 3, 4, 5, 6].map(() => new SignedInLiveClient(linksCase.application));

            // Each guest has its session, and so its token, before any
            // request takes the user's row.
            for (const guest of guests)
            {
                await guest.fetchCsrfToken();
            }

            const held = await linksCase.store.holdRowsOf(AuthLiveTable.Users, adaId);

            try
            {
                const answers = await held.releaseWhenAllWait(linksCase.applicationName, guests.map(async (guest) =>
                    await guest.send("POST", "/magic-link/use", { json: { token: token } })
                ));
                const signedInIds: (string | null)[] = [];

                for (const guest of guests)
                {
                    signedInIds.push(await signedInIdOf(guest));
                }

                const events = AuthLiveApp.eventsIn(linksCase.app.eventsFile);

                expect(answers.map((answer) => answer.status).sort()).toEqual([200, 422, 422, 422, 422, 422]);
                expect(signedInIds.filter((signedInId) => signedInId !== null)).toEqual([adaId]);
                expect(events.filter((event) => event.name === "UserSignedInEvent").map((event) => event.fields["method"]))
                    .toEqual([SignInMethod.MagicLink]);
                expect(events.filter((event) => event.name === "SignInFailedEvent").map((event) => [event.fields["reason"], event.fields["emailAddress"]]))
                    .toEqual(Array(5).fill([SignInFailureReason.MagicLinkUnusable, null]));
            }
            finally
            {
                await held.release();
            }
        });
    });

    describe("two requests for one link at once make one", () =>
    {
        liveTest("two reset requests at once, each sending inside its request and both waiting on the user's row, make one link and send one mail: the second finds the first's link under the lock", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-gap-direct");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const held = await linksCase.store.holdRowsOf(AuthLiveTable.Users, adaId);

            try
            {
                // Both pass the read of the gap made before the lock, which
                // finds no link yet, and wait for the user's row.
                const answers = await held.releaseWhenAllWait(linksCase.applicationName, [
                    postAsGuest(linksCase.application, "/password/forgot", { email: "ada@example.test" }),
                    postAsGuest(linksCase.application, "/password/forgot", { email: "ada@example.test" }),
                ]);

                expect(answers.map((answer) => answer.status)).toEqual([204, 204]);
                expect(ReceivedAuthMails.sentTo(linksCase.mailServer.mails, "ada@example.test").map((mail) => mail.kind)).toEqual([AuthMailKind.PasswordReset]);
                expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).toHaveLength(1);
                expect(AuthLiveApp.eventsIn(linksCase.app.eventsFile).filter((event) => event.name === "PasswordResetRequestedEvent")).toHaveLength(1);
            }
            finally
            {
                await held.release();
            }
        });

        liveTest("two reset requests at once with auth mail queued both answer 204 and queue a job each, and the two workers that run the jobs send one mail and make one link", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-gap-queued", { queuesMail: true });
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const answers = await Promise.all([
                postAsGuest(linksCase.application, "/password/forgot", { email: "ada@example.test" }),
                postAsGuest(linksCase.application, "/password/forgot", { email: "ada@example.test" }),
            ]);
            const queuedJobs = await QueueLiveApp.applicationRowsOf(harness, "jobs", { columns: ["job"], orderBy: "id" });

            expect(answers.map((answer) => answer.status)).toEqual([204, 204]);
            // No link exists until a worker makes one, so both requests
            // queued a job.
            expect(queuedJobs).toHaveLength(2);

            const workers = await Promise.all([
                QueueLiveApp.startWorker(linksCase.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT),
                QueueLiveApp.startWorker(linksCase.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT),
            ]);

            expect(await Promise.all(workers.map(async (worker) => await worker.waitForExit()))).toEqual([
                { exitCode: 0, signalCode: null },
                { exitCode: 0, signalCode: null },
            ]);
            // Both workers have exited, so no other mail can arrive.
            expect(ReceivedAuthMails.sentTo(linksCase.mailServer.mails, "ada@example.test").map((mail) => mail.kind)).toEqual([AuthMailKind.PasswordReset]);
            expect(await linksCase.store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).toHaveLength(1);
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("the lock order", () =>
    {
        liveTest("a reset link used and a new link asked for at once, round after round, never deadlock: both take the user's row before any link's", async () =>
        {
            const linksCase = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-links-lock-order");
            const adaId = await madeUser(linksCase.application, "ada@example.test", { hasPassword: true, emailVerified: true });
            const rounds: (readonly [boolean, number, number])[] = [];
            let usableToken = await resetTokenFor(linksCase, "ada@example.test");

            for (let round = 1; round <= LOCK_ORDER_ROUNDS; round += 1)
            {
                // The gap has passed, so the request for a link makes one.
                await linksCase.store.ageRowsOf(AuthLiveTable.ResetTokens, adaId, ["created_at"], PAST_THE_GAP);

                const mailCountBefore = ReceivedAuthMails.sentTo(linksCase.mailServer.mails, "ada@example.test").length;
                const held = await linksCase.store.holdRowsOf(AuthLiveTable.Users, adaId);

                try
                {
                    const [use, make] = await held.releaseWhenAllWait(linksCase.applicationName, [
                        postAsGuest(linksCase.application, "/password/reset", { token: usableToken, password: `${NEW_PASSWORD} ${round}` }),
                        postAsGuest(linksCase.application, "/password/forgot", { email: "ada@example.test" }),
                    ]);

                    // Whichever takes the row first, the use answers 204 or,
                    // when the new link replaced it first, 422; the request
                    // for a link answers 204 and sends one mail. A deadlock
                    // would fail the use with a 500, or the request for a
                    // link with no mail.
                    rounds.push([
                        use?.status === 204 || use?.status === 422,
                        make?.status ?? 0,
                        ReceivedAuthMails.sentTo(linksCase.mailServer.mails, "ada@example.test").length - mailCountBefore,
                    ]);
                }
                finally
                {
                    await held.release();
                }

                usableToken = ReceivedAuthMails.tokenOf(ReceivedAuthMails.lastSentTo(linksCase.mailServer.mails, "ada@example.test"));
            }

            expect(rounds).toEqual(Array(LOCK_ORDER_ROUNDS).fill([true, 204, 1]));
        });
    });
});

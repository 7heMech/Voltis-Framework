import { describe, expect, test } from "bun:test";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import type { ReceivedMail } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";

/**
 * Reads what an auth email carried out of the text body the fixture
 * apps' mail classes write, so the default suite and the live tier read
 * a link, a token or a code the same way. A wrong read would hand a case
 * a token it never sent, so each field is pinned.
 */

function sentMail(to: readonly string[], text: string | null): OutgoingMail
{
    return { to: to.map((address) => ({ address: address, name: null })), text: text } as unknown as OutgoingMail;
}

const RESET_BODY = [
    "KIND:password-reset",
    "LINK:http://app.test/reset-password?token=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
    "EXPIRES-AT-MS:1795000000000",
].join("\n");

describe("AuthMailReading", () =>
{
    test("reads the kind, the link, the token the link carries and the expiry of a mail an in-memory driver was handed", () =>
    {
        expect(AuthMailReading.ofSent(sentMail(["ada@example.test"], RESET_BODY))).toEqual({
            to: "ada@example.test",
            kind: "password-reset",
            link: "http://app.test/reset-password?token=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
            token: "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
            code: null,
            newEmail: null,
            expiresAtMs: 1795000000000,
        });
    });

    test("reads a code, and a link with no token, as the verification email carries them", () =>
    {
        const body = ["KIND:email-verification", "CODE:ABCD-EFGH", "LINK:http://app.test/verify-email", "EXPIRES-AT-MS:1"].join("\n");
        const read = AuthMailReading.ofSent(sentMail(["ada@example.test"], body));

        expect([read.code, read.link, read.token]).toEqual(["ABCD-EFGH", "http://app.test/verify-email", null]);
    });

    test("reads a mail the local server received the same way, from its envelope and its parsed text", () =>
    {
        const received = { envelopeRecipients: ["ada@example.test"], parsed: { text: RESET_BODY } } as unknown as ReceivedMail;

        expect(AuthMailReading.ofReceived(received).token).toBe("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE");
    });

    test("lastSentTo() reads the newest mail to an address, skipping mail to others", () =>
    {
        const older = sentMail(["ada@example.test"], RESET_BODY);
        const newer = sentMail(["ada@example.test"], RESET_BODY.replace("password-reset", "magic-link"));
        const other = sentMail(["grace@example.test"], RESET_BODY.replace("password-reset", "first-password"));

        expect(AuthMailReading.lastSentTo([older, newer, other], "ada@example.test").kind).toBe("magic-link");
        expect(() => AuthMailReading.lastSentTo([other], "ada@example.test")).toThrow("No mail was sent to ada@example.test");
    });

    test.each([
        ["no text body", sentMail(["ada@example.test"], null), "has no text body"],
        ["no KIND line", sentMail(["ada@example.test"], "LINK:http://app.test/"), "has no KIND line"],
        ["two recipients", sentMail(["ada@example.test", "grace@example.test"], RESET_BODY), "was sent to 2"],
    ])("fails loud on a mail with %s, which no fixture app's auth mail class sends", (_shape, mail, phrase) =>
    {
        expect(() => AuthMailReading.ofSent(mail)).toThrow(phrase);
    });
});

import { describe, expect, test } from "bun:test";

import { EmailAddressRule } from "@voltis/modules/Auth/Internal/EmailAddressRule";

/**
 * The rule every entry point of the Auth module judges an email address
 * by: sign-up, sign-in, a reset or magic link request, and a change of
 * address. An address it accepts is stored and mailed to, so anything a
 * mail server would refuse, or a header could be split by, must be
 * refused here. White space at either end is the one thing it removes;
 * the letter case is kept, since the column compares without regard to
 * case and no address is ever rewritten to find it.
 */

const DOMAIN = "@example.test";

/** An address of exactly `byteCount` bytes, all ASCII. */
function addressOfBytes(byteCount: number): string
{
    return `${"a".repeat(byteCount - DOMAIN.length)}${DOMAIN}`;
}

describe("EmailAddressRule.normalise — addresses a user can have", () =>
{
    test.each([
        ["a plain address", "ada@example.test", "ada@example.test"],
        ["one with a plus tag", "ada+news@example.test", "ada+news@example.test"],
        ["one with a subdomain", "ada@mail.example.test", "ada@mail.example.test"],
        ["one in capitals, whose case is kept", "Ada.Lovelace@Example.Test", "Ada.Lovelace@Example.Test"],
        ["one with spaces at each end, which are removed", "  ada@example.test  ", "ada@example.test"],
        ["one with a tab and a line feed at the ends, which are removed", "\tada@example.test\n", "ada@example.test"],
        ["one with a carriage return and line feed after it", "ada@example.test\r\n", "ada@example.test"],
    ])("%s is accepted as %p", (_label, candidate, expected) =>
    {
        expect(EmailAddressRule.normalise(candidate)).toBe(expected);
    });

    test("an address of exactly 254 bytes, the most a mail server takes, is accepted", () =>
    {
        const address = addressOfBytes(254);

        expect(Buffer.byteLength(address, "utf8")).toBe(254);
        expect(EmailAddressRule.normalise(address)).toBe(address);
    });

    test("the byte limit is judged after the trim, so 254 bytes with spaces around them are accepted", () =>
    {
        const address = addressOfBytes(254);

        expect(EmailAddressRule.normalise(`  ${address}  `)).toBe(address);
    });
});

describe("EmailAddressRule.normalise — what is not an address", () =>
{
    test("an address of 255 bytes is refused", () =>
    {
        expect(EmailAddressRule.normalise(addressOfBytes(255))).toBeNull();
    });

    test.each([
        ["empty", ""],
        ["white space alone", "   "],
        ["with no @", "ada.example.test"],
        ["with nothing before the @", "@example.test"],
        ["with nothing after the @", "ada@"],
        ["with two @", "ada@lovelace@example.test"],
        ["with a space inside", "ada lovelace@example.test"],
        ["with a line break inside, which could split a mail header", "ada@example.test\nBcc: eve@example.test"],
        ["with a carriage return inside", "ada@example.test\rX: y"],
        ["with a NUL inside", "ada\x00@example.test"],
        ["with a DEL inside", "ada\x7F@example.test"],
        ["with a C1 control inside", "ada\x85@example.test"],
        ["with a letter outside ASCII", "émile@example.test"],
        ["with an internationalised domain", "ada@examplé.test"],
        ["with a zero-width space inside", "ada\u200B@example.test"],
        ["with a lone surrogate", "ada\uD83D@example.test"],
        ["with angle brackets, as a display form", "Ada <ada@example.test>"],
        ["with a domain label that ends in a hyphen", "ada@example-.test"],
    ])("an address %s is refused", (_label, candidate) =>
    {
        expect(EmailAddressRule.normalise(candidate)).toBeNull();
    });

    test.each([
        ["null", null],
        ["undefined", undefined],
        ["a number", 42],
        ["an array holding an address", ["ada@example.test"]],
        ["an object with an address", { address: "ada@example.test" }],
        ["a String object", new String("ada@example.test")],
    ])("a value that is not text, %s, is refused", (_label, candidate) =>
    {
        expect(EmailAddressRule.normalise(candidate)).toBeNull();
    });
});

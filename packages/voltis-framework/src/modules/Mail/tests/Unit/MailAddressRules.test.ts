import { describe, expect, test } from "bun:test";

import { MailAddressRules } from "#voltis/modules/Mail/Composition/MailAddressRules";
import { InvalidMailAddressError } from "#voltis/modules/Mail/Errors/InvalidMailAddressError";

/**
 * What the Mail module takes as an address. An address is often a
 * visitor's, so it is the first place a mail can be made to go somewhere
 * else: these cases pin that nothing shaped other than `name@domain`
 * passes, that a name can never carry a line break into a header, and
 * that a refusal never repeats what it refused.
 */

const NUL: string = String.fromCodePoint(0x00);

const LINE_SEPARATOR: string = String.fromCodePoint(0x2028);

const LONE_HIGH_SURROGATE: string = String.fromCharCode(0xD83D);

/** The phrase only the shape check's message holds. */
const SHAPE_PHRASE: string = "it is not shaped like an email address (name@domain)";

/** The phrase only the type check of the whole input holds. */
const INPUT_TYPE_PHRASE: string = "an address is text, or an object with an address and a name";

/** An address of exactly `byteLength` ASCII bytes, in a shape the pattern takes: no label of its domain is over 63 characters. */
function addressOfByteLength(byteLength: number): string
{
    const domain = `${"d".repeat(63)}.test`;
    const localPart = "l".repeat(byteLength - domain.length - 1);

    return `${localPart}@${domain}`;
}

/** The refusal `normalise()` gives `addressInput`, failing the case when it gives none. */
function refusalOf(addressInput: unknown, field: string = "to"): InvalidMailAddressError
{
    try
    {
        MailAddressRules.normalise(addressInput, field);
    }
    catch (refusal)
    {
        if (refusal instanceof InvalidMailAddressError)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error(`Expected InvalidMailAddressError for ${JSON.stringify(addressInput) ?? String(addressInput)}, and the address was accepted.`);
}

describe("MailAddressRules.normalise — an address given as text", () =>
{
    test("a plain address is taken as it is, with no name", () =>
    {
        expect(MailAddressRules.normalise("ada@example.test", "to")).toEqual({ address: "ada@example.test", name: null });
    });

    test("white space around an address is removed, a trailing line break included, since nothing of it reaches the address", () =>
    {
        expect(MailAddressRules.normalise("  ada@example.test\t", "to").address).toBe("ada@example.test");
        expect(MailAddressRules.normalise("ada@example.test\r\n", "to").address).toBe("ada@example.test");
    });

    test("every character the pattern allows before the @ is accepted, and an address keeps its case", () =>
    {
        expect(MailAddressRules.normalise("Ada.Lovelace+news!#$%&'*/=?^_`{|}~-@Example.test", "to").address)
            .toBe("Ada.Lovelace+news!#$%&'*/=?^_`{|}~-@Example.test");
    });

    test("an address of exactly 254 bytes is accepted, and one of 255 is refused as too long, before its shape is judged", () =>
    {
        const longest = addressOfByteLength(MailAddressRules.MAXIMUM_ADDRESS_BYTES);
        const oneOver = addressOfByteLength(MailAddressRules.MAXIMUM_ADDRESS_BYTES + 1);

        expect(Buffer.byteLength(longest, "utf8")).toBe(254);
        expect(MailAddressRules.normalise(longest, "to").address).toBe(longest);
        expect(refusalOf(oneOver).message).toContain("it is longer than the 254 bytes a mail server takes.");
        expect(refusalOf(oneOver).message).not.toContain(SHAPE_PHRASE);
    });

    test("the length is counted in bytes after the white space is removed, so padding does not make an address too long", () =>
    {
        const longest = addressOfByteLength(MailAddressRules.MAXIMUM_ADDRESS_BYTES);

        expect(MailAddressRules.normalise(`   ${longest}   `, "to").address).toBe(longest);
    });

    test("empty text and text that is only white space are refused as empty, not as misshapen", () =>
    {
        for (const emptyInput of ["", "   ", "\r\n\t"])
        {
            expect(refusalOf(emptyInput).message).toContain("it is empty.");
        }
    });
});

describe("MailAddressRules.normalise — shapes that are not an address", () =>
{
    test("each shape the pattern refuses is refused by the shape check", () =>
    {
        const misshapen: readonly string[] = [
            "not an address",
            "ada",
            "ada@",
            "@example.test",
            "ada@@example.test",
            "ada lovelace@example.test",
            "ada@example .test",
            "ada@example..test",
            "ada@-example.test",
            "ada@example-.test",
            "ada@.example.test",
            "ada@example.test.",
            "ada@exa_mple.test",
            `ada@${"d".repeat(64)}.test`,
            "ada@[127.0.0.1]",
            "ada,grace@example.test",
            "ada;grace@example.test",
            "\"ada lovelace\"@example.test",
        ];
        const accepted = misshapen.filter((addressInput) => refusalOf(addressInput).message.includes(SHAPE_PHRASE) === false);

        expect(accepted).toEqual([]);
    });

    test("a display form with the name and angle brackets in one text is refused: a name is given beside the address, as { address, name }", () =>
    {
        expect(refusalOf("Ada Lovelace <ada@example.test>").message).toContain(SHAPE_PHRASE);
        expect(refusalOf("<ada@example.test>").message).toContain(SHAPE_PHRASE);
    });

    test("an address that tries to add a recipient or a header with a line break inside it is refused", () =>
    {
        const injections: readonly string[] = [
            "ada@example.test\r\nBcc: attacker@evil.test",
            "ada@example.test\nattacker@evil.test",
            "ada\r\n@example.test",
            `ada@example.test${LINE_SEPARATOR}attacker@evil.test`,
            `ada${NUL}@example.test`,
            `ada@example.test${NUL}.evil.test`,
        ];

        for (const injection of injections)
        {
            expect(refusalOf(injection).message).toContain(SHAPE_PHRASE);
        }
    });

    test("an address with a character outside ASCII is refused, before or after the @", () =>
    {
        const nonAscii: readonly string[] = [
            "josé@example.test",
            "ada@exämple.test",
            "\u{1F642}@example.test",
            "ada@example.\u{1F642}",
            `ada${LONE_HIGH_SURROGATE}@example.test`,
            `ada${String.fromCodePoint(0x200B)}@example.test`,
        ];

        for (const addressInput of nonAscii)
        {
            expect(refusalOf(addressInput).message).toContain(SHAPE_PHRASE);
        }
    });
});

describe("MailAddressRules.normalise — an address given as { address, name }", () =>
{
    test("the address is checked as text is, and the name kept beside it", () =>
    {
        expect(MailAddressRules.normalise({ address: " ada@example.test ", name: "Ada Lovelace" }, "to"))
            .toEqual({ address: "ada@example.test", name: "Ada Lovelace" });
    });

    test("a name with a right-to-left override in it reads as it was given, the override removed", () =>
    {
        expect(MailAddressRules.normalise({ address: "ada@example.test", name: "Ada\u202E ecalovel" }, "to").name).toBe("Ada ecalovel");
    });

    test("a name that is missing, undefined, null, empty, only white space or only direction controls is no name", () =>
    {
        const withoutAName: readonly unknown[] = [
            { address: "ada@example.test" },
            { address: "ada@example.test", name: undefined },
            { address: "ada@example.test", name: null },
            { address: "ada@example.test", name: "" },
            { address: "ada@example.test", name: "   " },
            { address: "ada@example.test", name: "\u202E \u2066\u200F" },
        ];

        for (const addressInput of withoutAName)
        {
            expect(MailAddressRules.normalise(addressInput, "to").name).toBeNull();
        }
    });

    test("a line break in a name becomes a space, so a name cannot start a header of its own", () =>
    {
        const normalised = MailAddressRules.normalise({ address: "ada@example.test", name: "Ada\r\nBcc: attacker@evil.test" }, "to");

        expect(normalised.name).toBe("Ada Bcc: attacker@evil.test");
    });

    test("a name that is only control characters and line breaks becomes no name, not an empty one", () =>
    {
        const normalised = MailAddressRules.normalise({ address: "ada@example.test", name: `\r\n${NUL}\t${LINE_SEPARATOR}` }, "to");

        expect(normalised.name).toBeNull();
    });

    test("a name with emoji, accents, quotes and angle brackets is kept as written: the driver is what writes it into a header", () =>
    {
        const name = "\u{1F642} José \"Pepe\" <admin@evil.test>";

        expect(MailAddressRules.normalise({ address: "ada@example.test", name: name }, "to").name).toBe(name);
    });

    test("a very long name is kept whole", () =>
    {
        const longName = "name ".repeat(4_000).trim();

        expect(MailAddressRules.normalise({ address: "ada@example.test", name: longName }, "to").name).toBe(longName);
    });

    test("a name holding a lone surrogate is refused, never repaired", () =>
    {
        expect(refusalOf({ address: "ada@example.test", name: `Ada${LONE_HIGH_SURROGATE}` }).message)
            .toContain("its name holds broken text (a lone surrogate).");
    });

    test("a name that is not text is refused as a name, with the address untouched by the message", () =>
    {
        for (const name of [42, true, ["Ada"], { first: "Ada" }])
        {
            expect(refusalOf({ address: "ada@example.test", name: name }).message).toContain("its name is not text.");
        }
    });

    test("an object whose address is missing or not text is refused for its address", () =>
    {
        for (const addressInput of [{}, { name: "Ada" }, { address: 42 }, { address: null }, { address: ["ada@example.test"] }])
        {
            expect(refusalOf(addressInput).message).toContain("its address is not text.");
        }
    });

    test("an address and a name are read from the object's own fields only, never from what it inherits", () =>
    {
        const inheritsAnAddress: unknown = Object.create({ address: "ada@example.test", name: "Inherited" });
        const inheritsAName: unknown = Object.assign(Object.create({ name: "Inherited" }) as object, { address: "ada@example.test" });

        expect(refusalOf(inheritsAnAddress).message).toContain("its address is not text.");
        expect(MailAddressRules.normalise(inheritsAName, "to").name).toBeNull();
    });

    test("fields beside address and name are dropped, so the result holds those two alone", () =>
    {
        const normalised = MailAddressRules.normalise({ address: "ada@example.test", name: "Ada", extra: "dropped" }, "to");

        expect(Object.keys(normalised).sort()).toEqual(["address", "name"]);
    });
});

describe("MailAddressRules.normalise — what is not an address at all", () =>
{
    test("a number, a boolean, null, undefined, a function and an array are each refused by the check of what was given", () =>
    {
        const notAddresses: readonly unknown[] = [42, true, null, undefined, () => "ada@example.test", ["ada@example.test"], Symbol("ada")];

        for (const addressInput of notAddresses)
        {
            let refusal: unknown = null;

            try
            {
                MailAddressRules.normalise(addressInput, "to");
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(InvalidMailAddressError);
            expect((refusal as InvalidMailAddressError).message).toContain(INPUT_TYPE_PHRASE);
        }
    });
});

describe("MailAddressRules — what a refusal carries", () =>
{
    test("the message names the field and the problem, and never repeats the address, which the error carries apart from it", () =>
    {
        const attack = "victim@example.test\r\nBcc: attacker@evil.test";
        const refusal = refusalOf(attack, "replyTo");

        expect(refusal.field).toBe("replyTo");
        expect(refusal.invalidAddress).toBe(attack);
        expect(refusal.message).toStartWith("The 'replyTo' address of a mail is not usable: ");
        expect(refusal.message).not.toContain("attacker");
        expect(refusal.message).not.toContain("victim");
        expect(refusal.message.includes("\n")).toBe(false);
    });

    test("for an object, the error carries the whole object that was given, and the message none of it", () =>
    {
        const addressInput = { address: "nobody at all", name: "Secret Name" };
        const refusal = refusalOf(addressInput, "from");

        expect(refusal.invalidAddress).toBe(addressInput);
        expect(refusal.message).not.toContain("nobody");
        expect(refusal.message).not.toContain("Secret Name");
    });
});

describe("MailAddressRules.normaliseMany — one address or several", () =>
{
    test("one address becomes a list of one, and a list keeps its order", () =>
    {
        expect(MailAddressRules.normaliseMany("ada@example.test", "to")).toEqual([{ address: "ada@example.test", name: null }]);
        expect(MailAddressRules.normaliseMany(["grace@example.test", { address: "ada@example.test", name: "Ada" }], "cc")).toEqual([
            { address: "grace@example.test", name: null },
            { address: "ada@example.test", name: "Ada" },
        ]);
    });

    test("an empty list is an empty list, with nothing refused", () =>
    {
        expect(MailAddressRules.normaliseMany([], "bcc")).toEqual([]);
    });

    test("one bad address in a list refuses the whole list, naming the field", () =>
    {
        let refusal: unknown = null;

        try
        {
            MailAddressRules.normaliseMany(["ada@example.test", "not an address", "grace@example.test"], "cc");
        }
        catch (thrown)
        {
            refusal = thrown;
        }

        expect(refusal).toBeInstanceOf(InvalidMailAddressError);
        expect((refusal as InvalidMailAddressError).field).toBe("cc");
        expect((refusal as InvalidMailAddressError).invalidAddress).toBe("not an address");
        expect((refusal as InvalidMailAddressError).message).toContain(SHAPE_PHRASE);
    });

    test("a list inside a list is refused: an entry of a list is one address", () =>
    {
        let refusal: unknown = null;

        try
        {
            MailAddressRules.normaliseMany([["ada@example.test"]], "to");
        }
        catch (thrown)
        {
            refusal = thrown;
        }

        expect(refusal).toBeInstanceOf(InvalidMailAddressError);
        expect((refusal as InvalidMailAddressError).message).toContain(INPUT_TYPE_PHRASE);
    });

    test("the same address given twice is kept twice: removing duplicates is not this check's work", () =>
    {
        expect(MailAddressRules.normaliseMany(["ada@example.test", "ada@example.test"], "to")).toHaveLength(2);
    });
});

describe("MailAddressRules — writing a checked address out", () =>
{
    test("formatForDisplay() writes the name then the address in angle brackets, and the address alone when there is no name", () =>
    {
        expect(MailAddressRules.formatForDisplay({ address: "ada@example.test", name: "Ada Lovelace" })).toBe("Ada Lovelace <ada@example.test>");
        expect(MailAddressRules.formatForDisplay({ address: "ada@example.test", name: null })).toBe("ada@example.test");
    });

    test("domainOf() is everything after the last @, subdomains included", () =>
    {
        expect(MailAddressRules.domainOf("ada@example.test")).toBe("example.test");
        expect(MailAddressRules.domainOf("hello@mail.eu.example.test")).toBe("mail.eu.example.test");
    });
});

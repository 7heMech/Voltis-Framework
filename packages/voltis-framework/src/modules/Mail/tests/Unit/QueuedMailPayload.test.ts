import { describe, expect, test } from "bun:test";

import { QueuedMailPayloadError } from "#voltis/modules/Mail/Errors/QueuedMailPayloadError";
import { QueuedMailPayload } from "#voltis/modules/Mail/Internal/QueuedMailPayload";

/**
 * A queued mail read back from the queue's row. The row is outside the
 * process: another program, a hand edit or a newer version of the
 * application may have written it. So every field is checked to what it
 * can hold before a mail is built from it, each refusal names the field,
 * and the result is built afresh, so nothing `queue()` never wrote
 * reaches the code that sends the mail.
 */

const MESSAGE_ID: string = "<5f0c1c2e-1111-4222-8333-444455556666@example.test>";

const STORED_INLINE_MAIL = {
    version: 1,
    messageId: MESSAGE_ID,
    mailer: "smtp",
    mail: { kind: "inline", subject: "Stored subject", text: "Stored body", headers: { "X-Campaign": "spring" } },
    to: [{ address: "ada@example.test", name: "Ada" }],
    cc: [{ address: "copied@example.test", name: null }],
    bcc: [],
    replyTo: [{ address: "replies@example.test", name: null }],
    from: { address: "sender@example.test", name: "Sender" },
} as const;

const STORED_CLASS_MAIL = {
    ...STORED_INLINE_MAIL,
    mail: {
        kind: "class",
        classKey: "modules/Greetings/Application/Mail/WelcomeMail.ts#WelcomeMail",
        className: "WelcomeMail",
        props: { name: "Ada", visits: 3 },
    },
    from: null,
} as const;

/** The stored inline mail with `overrides` over its top-level fields. */
function storedWith(overrides: Record<string, unknown>): Record<string, unknown>
{
    return { ...STORED_INLINE_MAIL, ...overrides };
}

/** The stored inline mail with `overrides` over the fields of its `mail`. */
function storedWithInlineMail(overrides: Record<string, unknown>): Record<string, unknown>
{
    return { ...STORED_INLINE_MAIL, mail: { ...STORED_INLINE_MAIL.mail, ...overrides } };
}

/** The stored class mail with `overrides` over the fields of its `mail`. */
function storedWithClassMail(overrides: Record<string, unknown>): Record<string, unknown>
{
    return { ...STORED_CLASS_MAIL, mail: { ...STORED_CLASS_MAIL.mail, ...overrides } };
}

/** The refusal reading `payload` gives, failing loud when it is read or refused with another error. */
function refusalOf(payload: unknown): QueuedMailPayloadError
{
    try
    {
        QueuedMailPayload.read(payload);
    }
    catch (readError)
    {
        if (readError instanceof QueuedMailPayloadError)
        {
            return readError;
        }

        throw readError;
    }

    throw new Error("The stored data was read, and a refusal was expected.");
}

describe("QueuedMailPayload — stored data that queue() wrote", () =>
{
    test("an inline mail is read back field for field", () =>
    {
        expect(QueuedMailPayload.read(STORED_INLINE_MAIL)).toEqual({
            version: 1,
            messageId: MESSAGE_ID,
            mailer: "smtp",
            mail: { kind: "inline", subject: "Stored subject", text: "Stored body", headers: { "X-Campaign": "spring" } },
            to: [{ address: "ada@example.test", name: "Ada" }],
            cc: [{ address: "copied@example.test", name: null }],
            bcc: [],
            replyTo: [{ address: "replies@example.test", name: null }],
            from: { address: "sender@example.test", name: "Sender" },
        });
    });

    test("a mail class is read back by its key, its name and its props, with no sender when the call named none", () =>
    {
        const read = QueuedMailPayload.read(STORED_CLASS_MAIL);

        expect(read.mail).toEqual({
            kind: "class",
            classKey: "modules/Greetings/Application/Mail/WelcomeMail.ts#WelcomeMail",
            className: "WelcomeMail",
            props: { name: "Ada", visits: 3 },
        });
        expect(read.from).toBeNull();
    });

    test("it survives the queue's own storage: the same data after a round trip through JSON reads the same", () =>
    {
        const afterStorage: unknown = JSON.parse(JSON.stringify(STORED_CLASS_MAIL));

        expect(QueuedMailPayload.read(afterStorage)).toEqual(QueuedMailPayload.read(STORED_CLASS_MAIL));
    });

    test("an inline mail stored with no headers reads as one with none", () =>
    {
        const withoutHeaders = { ...STORED_INLINE_MAIL, mail: { kind: "inline", subject: "Stored subject", text: "Stored body" } };
        const read = QueuedMailPayload.read(withoutHeaders);

        expect(read.mail).toEqual({ kind: "inline", subject: "Stored subject", text: "Stored body", headers: {} });
    });

    test("a class name may hold the characters an identifier can: letters, digits, _ and $", () =>
    {
        const read = QueuedMailPayload.read(storedWithClassMail({ className: "_Welcome$Mail2" }));

        expect(read.mail.kind === "class" ? read.mail.className : null).toBe("_Welcome$Mail2");
    });

    test("a mailer's name of the longest length read is read, and one character more is refused", () =>
    {
        const longestName = "m".repeat(1024);

        expect(QueuedMailPayload.read(storedWith({ mailer: longestName })).mailer).toBe(longestName);
        expect(refusalOf(storedWith({ mailer: `${longestName}m` })).field).toBe("mailer");
    });
});

describe("QueuedMailPayload — the result is built afresh", () =>
{
    test("a key queue() never wrote is dropped at every level: the data, the mail and an address", () =>
    {
        const read = QueuedMailPayload.read({
            ...STORED_INLINE_MAIL,
            smuggled: "extra",
            mail: { ...STORED_INLINE_MAIL.mail, html: "<script>alert(1)</script>" },
            to: [{ address: "ada@example.test", name: "Ada", isAdmin: true }],
        });

        expect(Object.keys(read).sort()).toEqual(["bcc", "cc", "from", "mail", "mailer", "messageId", "replyTo", "to", "version"]);
        expect(Object.keys(read.mail).sort()).toEqual(["headers", "kind", "subject", "text"]);
        expect(read.to).toEqual([{ address: "ada@example.test", name: "Ada" }]);
    });

    test("nothing of the result is the stored object itself, so changing one cannot change the other", () =>
    {
        const stored = structuredClone(STORED_CLASS_MAIL) as unknown as { mail: { props: Record<string, unknown> }; to: unknown[] };
        const read = QueuedMailPayload.read(stored);

        expect(read).not.toBe(stored);
        expect(read.mail).not.toBe(stored.mail);
        expect(read.mail.kind === "class" ? read.mail.props : null).not.toBe(stored.mail.props);
        expect(read.to).not.toBe(stored.to);
    });

    test("fields the stored object only inherits are not read as stored data", () =>
    {
        const inheritsEveryField: unknown = Object.create(STORED_INLINE_MAIL);

        expect(refusalOf(inheritsEveryField).field).toBe("version");
    });

    test("a __proto__ key in the stored data or its props reaches no prototype: the result and the props keep Object's", () =>
    {
        const stored: unknown = JSON.parse(
            "{\"__proto__\": {\"polluted\": true}, \"version\": 1, " +
            `"messageId": "${MESSAGE_ID}", "mailer": "smtp", ` +
            "\"mail\": {\"kind\": \"class\", \"classKey\": \"a.ts#A\", \"className\": \"A\", " +
            "\"props\": {\"__proto__\": {\"polluted\": true}, \"name\": \"Ada\"}}, " +
            "\"to\": [{\"address\": \"ada@example.test\", \"name\": null}], \"cc\": [], \"bcc\": [], \"replyTo\": [], \"from\": null}"
        );
        const read = QueuedMailPayload.read(stored);
        const props = read.mail.kind === "class" ? read.mail.props : null;

        expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
        expect(Object.getPrototypeOf(props)).toBe(Object.prototype);
        expect(Reflect.get(read, "polluted")).toBeUndefined();
        expect(Reflect.get({}, "polluted")).toBeUndefined();
    });
});

describe("QueuedMailPayload — each field outside what it can hold is refused by name", () =>
{
    test.each([
        ["null", null],
        ["an array", [STORED_INLINE_MAIL]],
        ["text", JSON.stringify(STORED_INLINE_MAIL)],
        ["a number", 1],
        ["nothing at all", undefined],
    ])("stored data that is %s is refused as payload", (_label, payload) =>
    {
        const refusal = refusalOf(payload);

        expect(refusal.field).toBe("payload");
        expect(refusal.message).toContain("'payload' in its stored data is not an object.");
    });

    test.each([
        ["a later version", 2],
        ["the version as text", "1"],
        ["no version", undefined],
    ])("%s is refused as version, as a form this framework does not read", (_label, version) =>
    {
        const refusal = refusalOf(storedWith({ version: version }));

        expect(refusal.field).toBe("version");
        expect(refusal.message).toContain("is not a form this version of the framework reads.");
    });

    test.each([
        ["missing", undefined],
        ["a number", 5],
        ["with no angle brackets", "5f0c1c2e@example.test"],
        ["holding a line break and a header after it", "<a@b>\r\nBcc: other@evil.test"],
        ["holding a line break inside its brackets", "<a@example.test\nBcc: other@evil.test>"],
        ["holding a space", "<a b@example.test>"],
        ["holding a NUL", "<a@exam\x00ple.test>"],
        ["with two @ signs", "<a@b@example.test>"],
        ["with an angle bracket inside", "<a@exa<mple.test>"],
        ["with nothing after the @", "<a@>"],
        ["empty", ""],
    ])("a message id %s is refused as messageId", (_label, messageId) =>
    {
        expect(refusalOf(storedWith({ messageId: messageId })).field).toBe("messageId");
    });

    test.each([
        ["empty", ""],
        ["a number", 5],
        ["holding a line break", "smtp\nother"],
        ["holding a line separator", "smtp\u2028other"],
        ["holding a NUL", "smtp\x00"],
        ["missing", undefined],
    ])("a mailer %s is refused as mailer", (_label, mailer) =>
    {
        const refusal = refusalOf(storedWith({ mailer: mailer }));

        expect(refusal.field).toBe("mailer");
        expect(refusal.message).toContain("is not a name.");
    });

    test.each([
        ["null", null],
        ["an array", [{ kind: "inline" }]],
        ["text", "inline"],
        ["missing", undefined],
    ])("a mail that is %s is refused as mail", (_label, mail) =>
    {
        expect(refusalOf(storedWith({ mail: mail })).field).toBe("mail");
    });

    test.each([
        ["a kind queue() never writes, with a rendered body beside it", { kind: "rendered", html: "<p>Injected</p>" }],
        ["no kind", { subject: "Stored subject", text: "Stored body" }],
        ["a kind that is not text", { kind: 1 }],
    ])("a mail with %s is refused as mail.kind", (_label, mail) =>
    {
        expect(refusalOf(storedWith({ mail: mail })).field).toBe("mail.kind");
    });

    test.each([
        ["holding a space", "Welcome Mail"],
        ["starting with a digit", "1WelcomeMail"],
        ["holding a path", "../WelcomeMail"],
        ["empty", ""],
        ["a number", 5],
        ["missing", undefined],
    ])("a class name %s is refused as mail.className", (_label, className) =>
    {
        expect(refusalOf(storedWithClassMail({ className: className })).field).toBe("mail.className");
    });

    test.each([
        ["empty", ""],
        ["holding a line break", "a.ts#A\nb.ts#B"],
        ["longer than any real key", "k".repeat(1025)],
        ["a number", 5],
        ["missing", undefined],
    ])("a class key %s is refused as mail.classKey", (_label, classKey) =>
    {
        expect(refusalOf(storedWithClassMail({ classKey: classKey })).field).toBe("mail.classKey");
    });

    test.each([
        ["an array", [1, 2]],
        ["null", null],
        ["text", "{\"name\":\"Ada\"}"],
        ["missing", undefined],
    ])("props that are %s are refused as mail.props", (_label, props) =>
    {
        expect(refusalOf(storedWithClassMail({ props: props })).field).toBe("mail.props");
    });

    test.each([
        ["subject", ""],
        ["subject", 5],
        ["subject", undefined],
        ["subject", "broken \uD83D text"],
        ["text", ""],
        ["text", null],
        ["text", "broken \uDE42 text"],
    ])("an inline mail's %s of %p is refused under its own name, as not text a mail can carry", (fieldName, value) =>
    {
        const refusal = refusalOf(storedWithInlineMail({ [fieldName]: value }));

        expect(refusal.field).toBe(`mail.${fieldName}`);
        expect(refusal.message).toContain("is not text a mail can carry.");
    });

    test.each([
        ["a header the framework writes itself", { Bcc: "other@evil.test" }],
        ["a header's value holding a line break", { "X-Campaign": "spring\r\nBcc: other@evil.test" }],
        ["a header's name holding a colon", { "X-Campaign: spring\r\nBcc": "other@evil.test" }],
        ["a header's value that is not text", { "X-Campaign": 5 }],
        ["headers as an array", [["X-Campaign", "spring"]]],
        ["headers as text", "X-Campaign: spring"],
    ])("%s is refused as mail.headers", (_label, headers) =>
    {
        const refusal = refusalOf(storedWithInlineMail({ headers: headers }));

        expect(refusal.field).toBe("mail.headers");
        expect(refusal.message).toContain("does not hold headers a mail can carry");
    });

    test("a header named __proto__, as JSON can hold one, is refused as mail.headers and reaches no prototype", () =>
    {
        const stored: unknown = JSON.parse(JSON.stringify(STORED_INLINE_MAIL).replace("\"X-Campaign\"", "\"__proto__\""));

        expect(refusalOf(stored).field).toBe("mail.headers");
    });

    describe.each(["to", "cc", "bcc", "replyTo"])("the %s list", (fieldName) =>
    {
        test.each([
            ["one address outside a list", { address: "ada@example.test", name: null }],
            ["text", "ada@example.test"],
            ["null", null],
            ["missing", undefined],
        ])("as %s is refused under its own name, as not a list", (_label, addresses) =>
        {
            const refusal = refusalOf(storedWith({ [fieldName]: addresses }));

            expect(refusal.field).toBe(fieldName);
            expect(refusal.message).toContain("is not a list of addresses.");
        });

        test.each([
            ["bare text, which queue() never stores", "ada@example.test"],
            ["null", null],
            ["a list inside the list", [{ address: "ada@example.test", name: null }]],
        ])("holding %s is refused under its own name, as not an object", (_label, storedAddress) =>
        {
            const refusal = refusalOf(storedWith({ [fieldName]: [storedAddress] }));

            expect(refusal.field).toBe(fieldName);
            expect(refusal.message).toContain("is not an object.");
        });

        test.each([
            ["an address with no @", { address: "not-an-address", name: null }],
            ["an address holding a header", { address: "ada@example.test\r\nBcc: other@evil.test", name: null }],
            ["an address that is not text", { address: 5, name: null }],
            ["no address", { name: "Ada" }],
            ["a name that is not text", { address: "ada@example.test", name: { first: "Ada" } }],
        ])("holding %s is refused under its own name, without repeating the address", (_label, storedAddress) =>
        {
            const refusal = refusalOf(storedWith({ [fieldName]: [{ address: "first@example.test", name: null }, storedAddress] }));

            expect(refusal.field).toBe(fieldName);
            expect(refusal.message).toContain("holds an address a mail cannot be sent to");
            expect(refusal.message).not.toContain("evil.test");
            expect(refusal.message).not.toContain("not-an-address");
        });
    });

    test.each([
        ["missing, which is not the null queue() writes for no sender", undefined],
        ["bare text", "sender@example.test"],
        ["a list", [{ address: "sender@example.test", name: null }]],
    ])("a sender that is %s is refused as from, as not an object", (_label, sender) =>
    {
        const refusal = refusalOf(storedWith({ from: sender }));

        expect(refusal.field).toBe("from");
        expect(refusal.message).toContain("is not an object.");
    });

    test("a sender whose address is not one is refused as from", () =>
    {
        const refusal = refusalOf(storedWith({ from: { address: "sender@example.test\nBcc: other@evil.test", name: null } }));

        expect(refusal.field).toBe("from");
        expect(refusal.message).toContain("holds an address a mail cannot be sent to");
    });
});

describe("QueuedMailPayload — what a stored address becomes", () =>
{
    test("an address is checked by the rules every address is, so white space around it is gone and a missing name is null", () =>
    {
        const read = QueuedMailPayload.read(storedWith({ to: [{ address: "  ada@example.test ", name: undefined }] }));

        expect(read.to).toEqual([{ address: "ada@example.test", name: null }]);
    });

    test("every refusal says the data is not what queue() writes, so its reader knows where to look", () =>
    {
        expect(refusalOf(storedWith({ version: 9 })).message).toContain("The data is not what queue() writes");
    });
});

describe("QueuedMailPayload.readReportFacts() — what a failed queued mail is reported with", () =>
{
    test("from data queue() wrote, it reads the same facts a full read gives: the id, the mailer, the class's name, the recipients and the sender", () =>
    {
        const fullRead = QueuedMailPayload.read(STORED_CLASS_MAIL);
        const facts = QueuedMailPayload.readReportFacts(STORED_CLASS_MAIL);

        expect(facts.ok).toBe(true);
        if (facts.ok === false) throw new Error("unreachable");
        expect(facts.value).toEqual({
            messageId: fullRead.messageId,
            mailer: fullRead.mailer,
            mailClassName: "WelcomeMail",
            recipients: { to: fullRead.to, cc: fullRead.cc, bcc: fullRead.bcc },
            sender: fullRead.from,
        });
    });

    test("an inline mail is reported with no class's name, and the sender the call named", () =>
    {
        const facts = QueuedMailPayload.readReportFacts(STORED_INLINE_MAIL);

        if (facts.ok === false) throw new Error("unreachable");
        expect(facts.value.mailClassName).toBeNull();
        expect(facts.value.sender).toEqual({ address: "sender@example.test", name: "Sender" });
    });

    test.each([
        ["a version this framework does not read", storedWithClassMail({}), { version: 2 }],
        ["props that are not an object", storedWithClassMail({ props: "not an object" }), {}],
        ["a class key that is not a name", storedWithClassMail({ classKey: "" }), {}],
        ["an inline mail's empty text", storedWithInlineMail({ text: "" }), {}],
        ["a reply address that is not an address", STORED_INLINE_MAIL, { replyTo: [{ address: "not an address", name: null }] }],
    ] as const)("data a full read refuses for %s still gives the facts, since the report carries none of it", (_description, stored, overrides) =>
    {
        const payload = { ...stored, ...overrides };

        expect(() => QueuedMailPayload.read(payload)).toThrow(QueuedMailPayloadError);
        expect(QueuedMailPayload.readReportFacts(payload).ok).toBe(true);
    });

    test.each([
        ["a message id", storedWith({ messageId: "no brackets" }), "messageId"],
        ["a mailer", storedWith({ mailer: "" }), "mailer"],
        ["a kind of mail", storedWithInlineMail({ kind: "rendered" }), "mail.kind"],
        ["a class's name", storedWithClassMail({ className: "not a name" }), "mail.className"],
        ["a recipient", storedWith({ bcc: [{ address: "not an address", name: null }] }), "bcc"],
        ["a sender", storedWith({ from: { address: "not an address", name: null } }), "from"],
    ] as const)("data without %s it can read is an error result naming the field, never a throw", (_description, payload, field) =>
    {
        const facts = QueuedMailPayload.readReportFacts(payload);

        expect(facts.ok).toBe(false);
        if (facts.ok === true) throw new Error("unreachable");
        expect(facts.error).toBeInstanceOf(QueuedMailPayloadError);
        expect(facts.error.field).toBe(field);
    });

    test("something that is not an object at all is an error result naming the payload", () =>
    {
        const facts = QueuedMailPayload.readReportFacts("a string");

        if (facts.ok === true) throw new Error("unreachable");
        expect(facts.error.field).toBe("payload");
    });
});

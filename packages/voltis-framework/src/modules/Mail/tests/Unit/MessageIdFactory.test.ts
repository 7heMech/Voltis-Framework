import { describe, expect, test } from "bun:test";

import { MessageIdFactory } from "@voltis/modules/Mail/Composition/MessageIdFactory";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import type { MailEnvelopeDraft } from "@voltis/modules/Mail/Types/MailEnvelopeDraft";

/**
 * The id every mail carries in its `Message-ID` header, made before the
 * mail is built so that its events and its history row share one key
 * whatever happens to the mail. The id's domain is written into a
 * header, so these cases pin where the domain comes from and that only a
 * plain host name is ever used for it.
 */

/** What the id's local part is: a version 4 uuid in lower case. */
const UUID: string = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

/** The settings of an app whose `config/mail.ts` names `defaultSender`, or none, at `applicationUrl`. */
function settingsWith(defaultSender: string | null, applicationUrl: string | null): MailSettings
{
    return MailSettings.fromConfig(
        {
            default: "log",
            mailers: { log: { driver: "log" } },
            ...(defaultSender === null ? {} : { from: { address: defaultSender } }),
        },
        applicationUrl
    );
}

/** A send addressed to one recipient, from `sender` when the call named one. */
function draftFrom(sender: MailAddress | null): MailEnvelopeDraft
{
    return { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [], replyTo: [], from: sender };
}

/** The domain of an id: what stands between its `@` and its closing angle bracket. */
function domainOfId(messageId: string): string
{
    return messageId.slice(messageId.lastIndexOf("@") + 1, -1);
}

describe("MessageIdFactory.create — the shape of an id", () =>
{
    test("an id is a uuid and a domain in angle brackets, as a Message-ID header carries it", () =>
    {
        const messageId = MessageIdFactory.create(settingsWith("hello@example.test", "https://app.example.test"), draftFrom(null));

        expect(messageId).toMatch(new RegExp(`^<${UUID}@example\\.test>$`));
    });

    test("every call makes a new id, so two mails are never taken for one", () =>
    {
        const settings = settingsWith("hello@example.test", "https://app.example.test");
        const messageIds = Array.from({ length: 200 }, () => MessageIdFactory.create(settings, draftFrom(null)));

        expect(new Set(messageIds).size).toBe(200);
    });
});

describe("MessageIdFactory.create — the domain an id is made on", () =>
{
    test("with a sender in config/mail.ts, the id is on that sender's domain, a subdomain kept whole", () =>
    {
        const messageId = MessageIdFactory.create(settingsWith("hello@mail.eu.example.test", "https://app.example.test"), draftFrom(null));

        expect(domainOfId(messageId)).toBe("mail.eu.example.test");
    });

    test("the config's sender decides the domain even when the call names another sender, since it is the domain the app's mail is known by", () =>
    {
        const messageId = MessageIdFactory.create(
            settingsWith("hello@example.test", "https://app.example.test"),
            draftFrom({ address: "support@other.example.test", name: "Support" })
        );

        expect(domainOfId(messageId)).toBe("example.test");
    });

    test("with no sender in config/mail.ts, the id is on the domain of the sender the call named", () =>
    {
        const messageId = MessageIdFactory.create(
            settingsWith(null, "https://app.example.test"),
            draftFrom({ address: "support@other.example.test", name: null })
        );

        expect(domainOfId(messageId)).toBe("other.example.test");
    });

    test("with no sender known anywhere, the id is on the host of app.url", () =>
    {
        const messageId = MessageIdFactory.create(settingsWith(null, "https://app.example.test/base/path?x=1"), draftFrom(null));

        expect(domainOfId(messageId)).toBe("app.example.test");
    });

    test("the host of app.url is used without its port", () =>
    {
        const messageId = MessageIdFactory.create(settingsWith(null, "https://app.example.test:8443/base"), draftFrom(null));

        expect(domainOfId(messageId)).toBe("app.example.test");
    });

    test("an app.url whose host is an IPv6 address gives the id the host 'localhost', since brackets and colons are not a host name", () =>
    {
        const messageId = MessageIdFactory.create(settingsWith(null, "http://[::1]:3000"), draftFrom(null));

        expect(domainOfId(messageId)).toBe("localhost");
    });

    test("an app.url that does not parse, and no app.url at all, each give the id the host 'localhost'", () =>
    {
        for (const applicationUrl of ["not a url", "//missing-scheme.example.test", "", null])
        {
            const messageId = MessageIdFactory.create(settingsWith(null, applicationUrl), draftFrom(null));

            expect(messageId).toMatch(new RegExp(`^<${UUID}@localhost>$`));
        }
    });

    test("an app.url with a user, a password or text after the host puts none of it in the id", () =>
    {
        const messageId = MessageIdFactory.create(
            settingsWith(null, "https://user:secret@app.example.test/path>\r\nBcc: attacker@evil.test"),
            draftFrom(null)
        );

        expect(messageId).toMatch(new RegExp(`^<${UUID}@app\\.example\\.test>$`));
        expect(messageId).not.toContain("secret");
        expect(messageId).not.toContain("attacker");
    });
});

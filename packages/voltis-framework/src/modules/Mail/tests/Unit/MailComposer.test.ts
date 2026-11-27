import { describe, expect, test } from "bun:test";

import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { MailComposer } from "@voltis/modules/Mail/Composition/MailComposer";
import { MailAttachmentProblem } from "@voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailContentProblem } from "@voltis/modules/Mail/Enums/MailContentProblem";
import { MailAttachmentError } from "@voltis/modules/Mail/Errors/MailAttachmentError";
import { MailContentError } from "@voltis/modules/Mail/Errors/MailContentError";
import { MailHelperUnavailableError } from "@voltis/modules/Mail/Errors/MailHelperUnavailableError";
import { MailAttachment } from "@voltis/modules/Mail/MailAttachment";
import { MailMessage } from "@voltis/modules/Mail/MailMessage";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import { MailView } from "@voltis/modules/Mail/MailView";
import type { InlineMail } from "@voltis/modules/Mail/Types/InlineMail";
import type { MailClass } from "@voltis/modules/Mail/Types/MailClass";
import type { MailEnvelopeDraft } from "@voltis/modules/Mail/Types/MailEnvelopeDraft";
import type { MailHtmlBody } from "@voltis/modules/Mail/Types/MailHtmlBody";
import type { MailRecipients } from "@voltis/modules/Mail/Types/MailRecipients";
import type { PlacedMailClass } from "@voltis/modules/Mail/Types/PlacedMailClass";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ViewKindMismatchError } from "@voltis/modules/View/Errors/ViewKindMismatchError";
import { html } from "@voltis/modules/View/Helpers/html";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * The composer turns an inline mail, or a mail class with its props,
 * into the one mail a driver is handed. Every case here pins one of its
 * own decisions: which part of a mail it reads from where, the order it
 * judges them in, and the refusal each part can earn, by the problem the
 * error carries. The rules for an address, a header or a file's name are
 * the rule classes' own and are pinned in their suites.
 */

const MESSAGE_ID: string = "<0197f0c2-1111-7222-8333-444455556666@example.test>";

const INLINE_LABEL: string = "An inline mail";

/** A lone high surrogate, which is not well-formed text. */
const LONE_SURROGATE: string = "\uD83D";

/** A composer over a container holding a view renderer, with `hello@example.test` as the config's sender unless a case leaves it out. */
function composerWith(options: { readonly hasDefaultSender?: boolean; readonly hasViewRenderer?: boolean } = {}): MailComposer
{
    return new MailComposer(containerWith(options.hasViewRenderer ?? true), settingsWith(options.hasDefaultSender ?? true));
}

function containerWith(hasViewRenderer: boolean): ServiceContainer
{
    const container = createTestServiceContainer();

    if (hasViewRenderer)
    {
        container.registerFrameworkSingleton(ViewRenderer, new ViewRenderer(new HtmlSanitiser()), "ViewRenderer");
    }

    return container;
}

function settingsWith(hasDefaultSender: boolean): MailSettings
{
    return MailSettings.fromConfig(
        {
            default: "log",
            ...(hasDefaultSender ? { from: { address: "hello@example.test", name: "Example" } } : {}),
            mailers: { log: { driver: "log" } },
        },
        "https://app.example.test"
    );
}

/** What a send to `ada@example.test` names, with `overrides` over it. */
function draft(overrides: Partial<MailEnvelopeDraft> = {}): MailEnvelopeDraft
{
    return {
        to: [{ address: "ada@example.test", name: null }],
        cc: [],
        bcc: [],
        replyTo: [],
        from: null,
        ...overrides,
    };
}

/** A mail class as the class guard hands it on, under the name its source declares. */
function placed<PropsType extends object>(mailClass: MailClass<PropsType>, className: string): PlacedMailClass
{
    return { mailClass: mailClass as unknown as MailClass, classKey: `modules/Test/${className}.ts#${className}`, className: className };
}

/** The refusal composing `inlineMail` gives, which a case states is a refusal of the mail's content. */
async function contentRefusalOf(inlineMail: unknown, envelopeDraft: MailEnvelopeDraft = draft()): Promise<MailContentError>
{
    return await FailureCapture.rejection(
        async () => await composerWith().composeInlineMail(inlineMail as InlineMail, envelopeDraft, MESSAGE_ID),
        MailContentError
    );
}

/** A value shaped as a `MailAttachment` whose content is not bytes, as a cast or another copy of the module could hand over. */
function attachmentCarrying(content: unknown): MailAttachment
{
    const forged = Object.create(MailAttachment.prototype) as MailAttachment;

    Object.defineProperty(forged, Symbol.for("voltis.mail.mailAttachment"), { value: true });
    Object.defineProperty(forged, "source", { value: { kind: "bytes", bytes: content } });
    Object.defineProperty(forged, "name", { value: "forged.bin" });
    Object.defineProperty(forged, "mediaType", { value: "application/octet-stream" });

    return forged;
}

class GreetingMailView extends MailView<{ readonly name: string }>
{
    public override render(): Template
    {
        return html`
            <p>Hello, ${ this.props.name }</p>
        `;
    }
}

class PageGreetingView extends View
{
    public render(): Template
    {
        return html`<p>A page's view</p>`;
    }
}

/** A mail class whose every part comes from its props, each returned as a promise, as a mail class may. */
class EveryPartMail extends MailMessage<{
    readonly subject: string;
    readonly html: MailHtmlBody | null;
    readonly text: string | null;
    readonly from: string | null;
    readonly replyTo: MailRecipients | null;
}>
{
    public override async subject(): Promise<string>
    {
        return this.props.subject;
    }

    public override async html(): Promise<MailHtmlBody | null>
    {
        return this.props.html;
    }

    public override async text(): Promise<string | null>
    {
        return this.props.text;
    }

    public override async from(): Promise<string | null>
    {
        return this.props.from;
    }

    public override async replyTo(): Promise<MailRecipients | null>
    {
        return this.props.replyTo;
    }

    public override async headers(): Promise<Record<string, string>>
    {
        return { "X-Campaign": "spring" };
    }

    public override async attachments(): Promise<readonly MailAttachment[]>
    {
        return [MailAttachment.fromBytes(Uint8Array.of(1, 2, 3), { name: "three.bin", mediaType: "application/octet-stream" })];
    }
}

/** A mail class that overrides only what a mail must have, so every other part is the base's own answer. */
class SubjectAndTextMail extends MailMessage
{
    public override subject(): string
    {
        return "Only a subject and text";
    }

    public override text(): string
    {
        return "The body.";
    }
}

class PropsEchoMail extends MailMessage<{ readonly note?: string }>
{
    public override subject(): string
    {
        return `props: ${JSON.stringify(this.props)}`;
    }

    public override text(): string
    {
        return "body";
    }
}

class LinkInTextMail extends MailMessage
{
    public override subject(): string
    {
        return "A link";
    }

    public override text(): string
    {
        return this.route("orders.show", { id: 1 });
    }
}

class LinkInConstructorMail extends MailMessage
{
    public constructor()
    {
        super();
        this.url("/too-early");
    }

    public override subject(): string
    {
        return "Never reached";
    }
}

describe("MailComposer — an inline mail", () =>
{
    test("a subject and a text body make a mail under the id it was given, to the people the send named, from the config's sender, with nothing else", async () =>
    {
        const outgoingMail = await composerWith().composeInlineMail({ subject: "Disk nearly full", text: "web-1 is 91% full." }, draft(), MESSAGE_ID);

        expect(outgoingMail).toEqual({
            messageId: MESSAGE_ID,
            from: { address: "hello@example.test", name: "Example" },
            to: [{ address: "ada@example.test", name: null }],
            cc: [],
            bcc: [],
            replyTo: [],
            subject: "Disk nearly full",
            html: null,
            text: "web-1 is 91% full.",
            headers: [],
            attachments: [],
        });
    });

    test("the send's cc and bcc lists reach the mail as they were named", async () =>
    {
        const outgoingMail = await composerWith().composeInlineMail(
            { subject: "s", text: "t" },
            draft({ cc: [{ address: "copied@example.test", name: "Copied" }], bcc: [{ address: "hidden@example.test", name: null }] }),
            MESSAGE_ID
        );

        expect(outgoingMail.cc).toEqual([{ address: "copied@example.test", name: "Copied" }]);
        expect(outgoingMail.bcc).toEqual([{ address: "hidden@example.test", name: null }]);
    });

    test.each([
        ["null", null],
        ["text", "Disk nearly full"],
        ["an array", [{ subject: "s", text: "t" }]],
        ["a number", 7],
        ["undefined", undefined],
    ])("%s in place of the mail is refused as not an inline mail, with the two forms send() takes", async (_label, notAMail) =>
    {
        const refused = await contentRefusalOf(notAMail);

        expect(refused.problem).toBe(MailContentProblem.InvalidInlineMail);
        expect(refused.mailName).toBe(INLINE_LABEL);
        expect(refused.message).toContain("send() takes a mail class with its props, or an object describing the mail");
    });

    test("a mail that names nobody to send it to is refused before anything else about it is judged", async () =>
    {
        const refused = await contentRefusalOf({ subject: 7 }, draft({ to: [] }));

        expect(refused.problem).toBe(MailContentProblem.NoRecipient);
    });

    test("a mail addressed only in cc, or only in bcc, has a recipient", async () =>
    {
        const copiedOnly = draft({ to: [], cc: [{ address: "copied@example.test", name: null }] });
        const hiddenOnly = draft({ to: [], bcc: [{ address: "hidden@example.test", name: null }] });

        expect((await composerWith().composeInlineMail({ subject: "s", text: "t" }, copiedOnly, MESSAGE_ID)).to).toEqual([]);
        expect((await composerWith().composeInlineMail({ subject: "s", text: "t" }, hiddenOnly, MESSAGE_ID)).bcc).toHaveLength(1);
    });
});

describe("MailComposer — the subject", () =>
{
    test("a line break or a control character in it becomes one space, and the ends are trimmed", async () =>
    {
        const outgoingMail = await composerWith().composeInlineMail({ subject: "  Order\r\nBcc: someone@evil.test\x00shipped ", text: "t" }, draft(), MESSAGE_ID);

        expect(outgoingMail.subject).toBe("Order Bcc: someone@evil.test shipped");
    });

    test("an emoji, text outside the Latin alphabet and a very long subject are kept as they are", async () =>
    {
        const longSubject = `Grüße \u{1F642} 日本語 ${"x".repeat(10_000)}`;
        const outgoingMail = await composerWith().composeInlineMail({ subject: longSubject, text: "t" }, draft(), MESSAGE_ID);

        expect(outgoingMail.subject).toBe(longSubject);
    });

    test.each([
        ["missing", undefined],
        ["a number", 42],
        ["null", null],
        ["an object", { toString: () => "Subject" }],
    ])("a subject that is %s is refused as not text", async (_label, subject) =>
    {
        const refused = await contentRefusalOf({ subject: subject, text: "t" });

        expect(refused.problem).toBe(MailContentProblem.InvalidSubject);
    });

    test.each([
        ["empty", ""],
        ["spaces alone", "   "],
        ["line breaks and control characters alone", "\r\n\t\x00"],
        ["direction controls alone", "\u202E\u2066 \u200F"],
    ])("a subject that is %s is refused as empty", async (_label, subject) =>
    {
        const refused = await contentRefusalOf({ subject: subject, text: "t" });

        expect(refused.problem).toBe(MailContentProblem.EmptySubject);
    });

    test("a subject holding a lone surrogate is refused as broken text, naming the subject, never repaired", async () =>
    {
        const refused = await contentRefusalOf({ subject: `Hello ${LONE_SURROGATE}`, text: "t" });

        expect(refused.problem).toBe(MailContentProblem.MalformedText);
        expect(refused.message).toContain("its subject holds broken text");
    });
});

describe("MailComposer — the bodies", () =>
{
    test("a text body is carried exactly as it was written: its line breaks, its indentation and the white space at its ends", async () =>
    {
        const text = "  Dear Ada,\r\n\r\n\tThank you.\n ";
        const outgoingMail = await composerWith().composeInlineMail({ subject: "s", text: text }, draft(), MESSAGE_ID);

        expect(outgoingMail.text).toBe(text);
    });

    test.each([
        ["empty", ""],
        ["white space alone", " \r\n\t "],
        ["a number", 42],
        ["an object", { body: "t" }],
    ])("a text body that is %s is refused, saying a mail with no text body leaves it out", async (_label, text) =>
    {
        const refused = await contentRefusalOf({ subject: "s", text: text });

        expect(refused.problem).toBe(MailContentProblem.InvalidTextBody);
        expect(refused.message).toContain("A mail with no text body leaves it out");
    });

    test("a text body holding a lone surrogate is refused as broken text, naming the text body", async () =>
    {
        const refused = await contentRefusalOf({ subject: "s", text: `Hello ${LONE_SURROGATE}` });

        expect(refused.problem).toBe(MailContentProblem.MalformedText);
        expect(refused.message).toContain("its text body holds broken text");
    });

    test("an html template is rendered as the HTML body, its values escaped and the white space of its own layout trimmed", async () =>
    {
        const outgoingMail = await composerWith().composeInlineMail(
            {
                subject: "s",
                html: html`
                    <p>${ "a < b" }</p>
                `,
            },
            draft(),
            MESSAGE_ID
        );

        expect(outgoingMail.html).toBe("<p>a &lt; b</p>");
        expect(outgoingMail.text).toBeNull();
    });

    test("a mail view is rendered as the HTML body, and a mail may carry both bodies", async () =>
    {
        const outgoingMail = await composerWith().composeInlineMail(
            { subject: "s", html: new GreetingMailView({ name: "Ada & Co" }), text: "Hello, Ada & Co" },
            draft(),
            MESSAGE_ID
        );

        expect(outgoingMail.html).toBe("<p>Hello, Ada &amp; Co</p>");
        expect(outgoingMail.text).toBe("Hello, Ada & Co");
    });

    test.each([
        ["HTML written as text", "<p>Hello</p>"],
        ["a number", 7],
        ["an object shaped like a template", { strings: ["<p>x</p>"], values: [] }],
        ["a mail view's class, not an instance of it", GreetingMailView],
    ])("an HTML body that is %s is refused, saying it must be a mail view or an html template", async (_label, htmlBody) =>
    {
        const refused = await contentRefusalOf({ subject: "s", html: htmlBody });

        expect(refused.problem).toBe(MailContentProblem.InvalidHtmlBody);
        expect(refused.message).toContain("its HTML body must be a mail view or an html template");
    });

    test("a page's view as the HTML body is refused by the renderer, by name, since its helpers read a request", async () =>
    {
        const mismatch = await FailureCapture.rejection(
            async () => await composerWith().composeInlineMail({ subject: "s", html: new PageGreetingView() as unknown as MailHtmlBody }, draft(), MESSAGE_ID),
            ViewKindMismatchError
        );

        expect(mismatch.viewName).toBe("PageGreetingView");
    });

    test("an HTML body whose rendered text holds a lone surrogate is refused as broken text, naming the HTML body", async () =>
    {
        const refused = await contentRefusalOf({ subject: "s", html: html`<p>${ `Hello ${LONE_SURROGATE}` }</p>` });

        expect(refused.problem).toBe(MailContentProblem.MalformedText);
        expect(refused.message).toContain("its HTML body holds broken text");
    });

    test("an HTML body in an app with no View module is refused, naming html as what cannot be used", async () =>
    {
        const unavailable = await FailureCapture.rejection(
            async () => await composerWith({ hasViewRenderer: false }).composeInlineMail({ subject: "s", html: html`<p>x</p>` }, draft(), MESSAGE_ID),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe("html");
        expect(unavailable.message).toContain("this app has no View module");
    });

    test("a text body alone needs no View module", async () =>
    {
        const outgoingMail = await composerWith({ hasViewRenderer: false }).composeInlineMail({ subject: "s", text: "t" }, draft(), MESSAGE_ID);

        expect(outgoingMail.text).toBe("t");
    });

    test.each([
        ["neither key", { subject: "s" }],
        ["both keys undefined", { subject: "s", html: undefined, text: undefined }],
        ["both keys null", { subject: "s", html: null, text: null }],
    ])("a mail with %s is refused as having no body, naming both ways to give it one", async (_label, inlineMail) =>
    {
        const refused = await contentRefusalOf(inlineMail);

        expect(refused.problem).toBe(MailContentProblem.NoBody);
        expect(refused.message).toContain("Give it an HTML body, a text body or both");
    });

    test("the subject is judged before the bodies, so a mail with no subject and no body is told about its subject", async () =>
    {
        const refused = await contentRefusalOf({ subject: " " });

        expect(refused.problem).toBe(MailContentProblem.EmptySubject);
    });
});

describe("MailComposer — who the mail is from, and who a reply goes to", () =>
{
    test("the sender the send named wins over the mail's own, which wins over the config's", async () =>
    {
        const composer = composerWith();
        const namedOnSend = draft({ from: { address: "send@example.test", name: "Named on the send" } });

        expect((await composer.composeInlineMail({ subject: "s", text: "t", from: "mail@example.test" }, namedOnSend, MESSAGE_ID)).from)
            .toEqual({ address: "send@example.test", name: "Named on the send" });
        expect((await composer.composeInlineMail({ subject: "s", text: "t", from: { address: "mail@example.test", name: "The mail's own" } }, draft(), MESSAGE_ID)).from)
            .toEqual({ address: "mail@example.test", name: "The mail's own" });
        expect((await composer.composeInlineMail({ subject: "s", text: "t" }, draft(), MESSAGE_ID)).from)
            .toEqual({ address: "hello@example.test", name: "Example" });
    });

    test("with no sender on the send, on the mail or in the config, the mail is refused, naming both places to set one", async () =>
    {
        const refused = await FailureCapture.rejection(
            async () => await composerWith({ hasDefaultSender: false }).composeInlineMail({ subject: "s", text: "t" }, draft(), MESSAGE_ID),
            MailContentError
        );

        expect(refused.problem).toBe(MailContentProblem.NoSender);
        expect(refused.message).toContain("Set mail.from in config/mail.ts, or name a sender with from().");
    });

    test("a sender is asked for only after the bodies are judged, so a mail with no body and no sender is told about its body", async () =>
    {
        const refused = await FailureCapture.rejection(
            async () => await composerWith({ hasDefaultSender: false }).composeInlineMail({ subject: "s" } as InlineMail, draft(), MESSAGE_ID),
            MailContentError
        );

        expect(refused.problem).toBe(MailContentProblem.NoBody);
    });

    test("the reply addresses the send named win over the mail's own, which may be one address or several", async () =>
    {
        const composer = composerWith();
        const namedOnSend = draft({ replyTo: [{ address: "send-replies@example.test", name: null }] });
        const mailWithReplies = { subject: "s", text: "t", replyTo: ["first@example.test", { address: "second@example.test", name: "Second" }] };

        expect((await composer.composeInlineMail(mailWithReplies, namedOnSend, MESSAGE_ID)).replyTo)
            .toEqual([{ address: "send-replies@example.test", name: null }]);
        expect((await composer.composeInlineMail(mailWithReplies, draft(), MESSAGE_ID)).replyTo)
            .toEqual([{ address: "first@example.test", name: null }, { address: "second@example.test", name: "Second" }]);
        expect((await composer.composeInlineMail({ subject: "s", text: "t", replyTo: "one@example.test" }, draft(), MESSAGE_ID)).replyTo)
            .toEqual([{ address: "one@example.test", name: null }]);
    });
});

describe("MailComposer — headers and attachments", () =>
{
    test("the mail's own headers reach the mail as name and value pairs", async () =>
    {
        const outgoingMail = await composerWith().composeInlineMail({ subject: "s", text: "t", headers: { "X-Campaign": "spring" } }, draft(), MESSAGE_ID);

        expect(outgoingMail.headers).toEqual([{ name: "X-Campaign", value: "spring" }]);
    });

    test("an attachment made from bytes is handed over as those bytes, named and typed, with no content id", async () =>
    {
        const bytes = new TextEncoder().encode("a,b\n1,2\n");
        const outgoingMail = await composerWith().composeInlineMail(
            { subject: "s", text: "t", attachments: [MailAttachment.fromBytes(bytes, { name: "report.csv", mediaType: "text/csv" })] },
            draft(),
            MESSAGE_ID
        );

        expect(outgoingMail.attachments).toEqual([{ name: "report.csv", mediaType: "text/csv", content: bytes, contentId: null }]);
    });

    test.each([
        ["a path as text", "storage/report.pdf"],
        ["one attachment outside an array", MailAttachment.fromBytes(Uint8Array.of(1), { name: "a.bin", mediaType: "application/octet-stream" })],
        ["an object", { 0: "a" }],
    ])("attachments given as %s are refused as not an array, naming the mail and the two ways to make an attachment", async (_label, attachments) =>
    {
        const refused = await FailureCapture.rejection(
            async () => await composerWith().composeInlineMail({ subject: "s", text: "t", attachments: attachments } as unknown as InlineMail, draft(), MESSAGE_ID),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.NotAnAttachment);
        expect(refused.message).toStartWith("An inline mail cannot be sent: its attachments must be an array of MailAttachment");
    });

    test.each([
        ["an object naming a path", { path: "storage/report.pdf" }],
        ["bytes handed over bare", Uint8Array.of(1, 2)],
        ["null", null],
    ])("%s among the attachments is refused as not a MailAttachment", async (_label, notAnAttachment) =>
    {
        const refused = await FailureCapture.rejection(
            async () => await composerWith().composeInlineMail({ subject: "s", text: "t", attachments: [notAnAttachment] } as unknown as InlineMail, draft(), MESSAGE_ID),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.NotAnAttachment);
        expect(refused.message).toContain("one of its attachments is not a MailAttachment");
    });

    test("an attachment whose content is not bytes, as a cast could hand over, is refused when the mail is built", async () =>
    {
        const refused = await FailureCapture.rejection(
            async () => await composerWith().composeInlineMail({ subject: "s", text: "t", attachments: [attachmentCarrying("text, not bytes")] }, draft(), MESSAGE_ID),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.InvalidBytes);
        expect(refused.message).toBe("An attachment's content must be a Uint8Array.");
    });
});

describe("MailComposer — a mail class", () =>
{
    test("the container builds it, it is given its props, and each of its methods is awaited, a promise or not", async () =>
    {
        const outgoingMail = await composerWith().composeMailClass(
            placed(EveryPartMail, "EveryPartMail"),
            {
                subject: "Every part",
                html: new GreetingMailView({ name: "Ada" }),
                text: "Hello, Ada",
                from: "class@example.test",
                replyTo: "replies@example.test",
            },
            draft(),
            MESSAGE_ID
        );

        expect(outgoingMail).toEqual({
            messageId: MESSAGE_ID,
            from: { address: "class@example.test", name: null },
            to: [{ address: "ada@example.test", name: null }],
            cc: [],
            bcc: [],
            replyTo: [{ address: "replies@example.test", name: null }],
            subject: "Every part",
            html: "<p>Hello, Ada</p>",
            text: "Hello, Ada",
            headers: [{ name: "X-Campaign", value: "spring" }],
            attachments: [{ name: "three.bin", mediaType: "application/octet-stream", content: Uint8Array.of(1, 2, 3), contentId: null }],
        });
    });

    test("a mail class that overrides only its subject and text has no HTML body, no headers and no attachments, and the config's sender", async () =>
    {
        const outgoingMail = await composerWith().composeMailClass(placed(SubjectAndTextMail, "SubjectAndTextMail"), undefined, draft(), MESSAGE_ID);

        expect(outgoingMail.html).toBeNull();
        expect(outgoingMail.headers).toEqual([]);
        expect(outgoingMail.attachments).toEqual([]);
        expect(outgoingMail.replyTo).toEqual([]);
        expect(outgoingMail.from).toEqual({ address: "hello@example.test", name: "Example" });
    });

    test("a mail sent with no props reads an empty object as its props, and each mail is built afresh with its own", async () =>
    {
        const composer = composerWith();
        const withoutProps = await composer.composeMailClass(placed(PropsEchoMail, "PropsEchoMail"), undefined, draft(), MESSAGE_ID);
        const withProps = await composer.composeMailClass(placed(PropsEchoMail, "PropsEchoMail"), { note: "second" }, draft(), MESSAGE_ID);

        expect(withoutProps.subject).toBe("props: {}");
        expect(withProps.subject).toBe("props: {\"note\":\"second\"}");
    });

    test("a refusal names the mail by the name its source declares, which is not read from the class as it runs", async () =>
    {
        const refused = await FailureCapture.rejection(
            async () => await composerWith().composeMailClass(placed(EveryPartMail, "NameItsSourceDeclares"), { subject: " ", html: null, text: "t", from: null, replyTo: null }, draft(), MESSAGE_ID),
            MailContentError
        );

        expect(refused.problem).toBe(MailContentProblem.EmptySubject);
        expect(refused.mailName).toBe("The mail 'NameItsSourceDeclares'");
        expect(refused.message).toStartWith("The mail 'NameItsSourceDeclares' cannot be sent:");
    });

    test("a mail class whose html() and text() both answer null is refused as having no body", async () =>
    {
        const refused = await FailureCapture.rejection(
            async () => await composerWith().composeMailClass(placed(EveryPartMail, "EveryPartMail"), { subject: "s", html: null, text: null, from: null, replyTo: null }, draft(), MESSAGE_ID),
            MailContentError
        );

        expect(refused.problem).toBe(MailContentProblem.NoBody);
    });

    test("a link helper called from one of its methods, in an app with no HTTP module, is refused by the helper's name", async () =>
    {
        const unavailable = await FailureCapture.rejection(
            async () => await composerWith().composeMailClass(placed(LinkInTextMail, "LinkInTextMail"), undefined, draft(), MESSAGE_ID),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe("route");
        expect(unavailable.message).toContain("this app has no HTTP module");
    });

    test("a link helper called from its constructor is refused as called before the mail is ready, naming where to move the call", async () =>
    {
        const unavailable = await FailureCapture.rejection(
            async () => await composerWith().composeMailClass(placed(LinkInConstructorMail, "LinkInConstructorMail"), undefined, draft(), MESSAGE_ID),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe("url");
        expect(unavailable.message).toContain("the mail is not ready to build links yet");
    });
});

describe("MailComposer — what it names a mail by, and its checks other code shares", () =>
{
    test("a mail class is named by its class name, and an inline mail by what it is", () =>
    {
        expect(MailComposer.labelOf("WelcomeMail")).toBe("The mail 'WelcomeMail'");
        expect(MailComposer.inlineLabel()).toBe(INLINE_LABEL);
    });

    test("requireRecipients() passes a send that names anybody, and refuses one that names nobody by the label it was given", () =>
    {
        MailComposer.requireRecipients(draft(), "The mail 'WelcomeMail'");

        const refused = FailureCapture.thrown(
            () => MailComposer.requireRecipients(draft({ to: [] }), "The mail 'WelcomeMail'"),
            MailContentError
        );

        expect(refused.problem).toBe(MailContentProblem.NoRecipient);
        expect(refused.message).toBe("The mail 'WelcomeMail' cannot be sent: it names nobody to send it to.");
    });

    test("checkedTextBody() hands back a text body as it was written, and refuses one that is empty or broken", () =>
    {
        expect(MailComposer.checkedTextBody(" kept as written \n", INLINE_LABEL)).toBe(" kept as written \n");
        expect(FailureCapture.thrown(() => MailComposer.checkedTextBody("  ", INLINE_LABEL), MailContentError).problem)
            .toBe(MailContentProblem.InvalidTextBody);
        expect(FailureCapture.thrown(() => MailComposer.checkedTextBody(`x${LONE_SURROGATE}`, INLINE_LABEL), MailContentError).problem)
            .toBe(MailContentProblem.MalformedText);
    });
});

import { describe, expect, test } from "bun:test";

import { MailPreviewBuilder } from "#voltis/modules/Mail/Composition/MailPreviewBuilder";
import type { OutgoingAttachment } from "#voltis/modules/Mail/Types/OutgoingAttachment";
import { TestOutgoingMails } from "#voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * What `preview()` hands back for a mail that was built and will not be
 * sent. A browser cannot follow a `cid:` address, which names another
 * part of the same email, so each one is written as a `data:` address
 * holding the file, and a file is described where the sent mail would
 * carry its bytes.
 */

const LOGO_ID: string = "0197f0c2-aaaa-7222-8333-444455556666@embedded";

const BADGE_ID: string = "0197f0c2-bbbb-7222-8333-444455556666@embedded";

/** A file an HTML body embeds under `contentId`, holding `bytes`. */
function embeddedFile(contentId: string, bytes: Uint8Array, mediaType: string = "image/png"): OutgoingAttachment
{
    return { name: "embedded.png", mediaType: mediaType, content: bytes, contentId: contentId };
}

function base64Of(bytes: Uint8Array): string
{
    return Buffer.from(bytes).toString("base64");
}

describe("MailPreviewBuilder.previewOf() — what a preview holds", () =>
{
    test("the subject, the sender, every list of people, both bodies and the headers are the built mail's own", () =>
    {
        const outgoingMail = TestOutgoingMails.of({
            subject: "A preview",
            from: { address: "hello@example.test", name: "Example" },
            to: [{ address: "ada@example.test", name: "Ada" }],
            cc: [{ address: "copied@example.test", name: null }],
            bcc: [{ address: "hidden@example.test", name: null }],
            replyTo: [{ address: "replies@example.test", name: null }],
            html: "<p>Hello</p>",
            text: "Hello",
            headers: [{ name: "X-Campaign", value: "spring" }],
        });

        expect(MailPreviewBuilder.previewOf(outgoingMail)).toEqual({
            subject: "A preview",
            from: { address: "hello@example.test", name: "Example" },
            to: [{ address: "ada@example.test", name: "Ada" }],
            cc: [{ address: "copied@example.test", name: null }],
            bcc: [{ address: "hidden@example.test", name: null }],
            replyTo: [{ address: "replies@example.test", name: null }],
            html: "<p>Hello</p>",
            text: "Hello",
            headers: [{ name: "X-Campaign", value: "spring" }],
            files: [],
        });
    });

    test("a preview holds no message id, since it is of no mail that will exist", () =>
    {
        expect(Object.keys(MailPreviewBuilder.previewOf(TestOutgoingMails.of()))).not.toContain("messageId");
    });

    test("a mail with a text body alone previews with no HTML body, and one with an HTML body alone with no text", () =>
    {
        expect(MailPreviewBuilder.previewOf(TestOutgoingMails.of({ html: null, text: "Only text" })).html).toBeNull();
        expect(MailPreviewBuilder.previewOf(TestOutgoingMails.of({ html: "<p>Only HTML</p>", text: null })).text).toBeNull();
    });
});

describe("MailPreviewBuilder.previewOf() — the files", () =>
{
    test("each file is described by its name, media type and size, embedded or attached, in the order the mail carries them", () =>
    {
        const preview = MailPreviewBuilder.previewOf(TestOutgoingMails.of({
            html: `<img src="cid:${LOGO_ID}">`,
            attachments: [
                embeddedFile(LOGO_ID, Uint8Array.of(1, 2, 3, 4, 5, 6, 7)),
                TestOutgoingMails.attachment("report.bin", 300),
            ],
        }));

        expect(preview.files).toEqual([
            { name: "embedded.png", mediaType: "image/png", sizeInBytes: 7, isEmbedded: true },
            { name: "report.bin", mediaType: "application/octet-stream", sizeInBytes: 300, isEmbedded: false },
        ]);
    });

    test("a described file holds none of the file's bytes", () =>
    {
        const [describedFile] = MailPreviewBuilder.previewOf(TestOutgoingMails.of({ attachments: [TestOutgoingMails.attachment("report.bin")] })).files;

        expect(Object.keys(describedFile ?? {}).sort()).toEqual(["isEmbedded", "mediaType", "name", "sizeInBytes"]);
    });
});

describe("MailPreviewBuilder.previewOf() — an embedded file's address", () =>
{
    test("its cid: address is written as a data: address holding the file's media type and its bytes in base64, and no cid: is left", () =>
    {
        const logoBytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x7f);
        const preview = MailPreviewBuilder.previewOf(TestOutgoingMails.of({
            html: `<p>Hello</p><img src="cid:${LOGO_ID}" alt="Logo">`,
            attachments: [embeddedFile(LOGO_ID, logoBytes)],
        }));

        expect(preview.html).toBe(`<p>Hello</p><img src="data:image/png;base64,${base64Of(logoBytes)}" alt="Logo">`);
        expect(preview.html).not.toContain("cid:");
    });

    test("a file the HTML shows twice is written at both places", () =>
    {
        const logoBytes = Uint8Array.of(1, 2, 3);
        const dataAddress = `data:image/png;base64,${base64Of(logoBytes)}`;
        const preview = MailPreviewBuilder.previewOf(TestOutgoingMails.of({
            html: `<img src="cid:${LOGO_ID}"><footer><img src="cid:${LOGO_ID}"></footer>`,
            attachments: [embeddedFile(LOGO_ID, logoBytes)],
        }));

        expect(preview.html).toBe(`<img src="${dataAddress}"><footer><img src="${dataAddress}"></footer>`);
    });

    test("two embedded files are each written under their own address and media type", () =>
    {
        const logoBytes = Uint8Array.of(1, 2, 3);
        const badgeBytes = new TextEncoder().encode("<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
        const preview = MailPreviewBuilder.previewOf(TestOutgoingMails.of({
            html: `<img src="cid:${BADGE_ID}"><img src="cid:${LOGO_ID}">`,
            attachments: [embeddedFile(LOGO_ID, logoBytes), embeddedFile(BADGE_ID, badgeBytes, "image/svg+xml")],
        }));

        expect(preview.html).toBe(
            `<img src="data:image/svg+xml;base64,${base64Of(badgeBytes)}"><img src="data:image/png;base64,${base64Of(logoBytes)}">`
        );
    });

    test("bytes that are a window onto a larger buffer are written as that window alone", () =>
    {
        const largerBuffer = Uint8Array.of(9, 9, 9, 1, 2, 3, 9, 9);
        const window = largerBuffer.subarray(3, 6);
        const preview = MailPreviewBuilder.previewOf(TestOutgoingMails.of({
            html: `<img src="cid:${LOGO_ID}">`,
            attachments: [embeddedFile(LOGO_ID, window)],
        }));

        expect(preview.html).toBe(`<img src="data:image/png;base64,${base64Of(Uint8Array.of(1, 2, 3))}">`);
    });

    test("an embedded file with no bytes is written as an empty data: address", () =>
    {
        const preview = MailPreviewBuilder.previewOf(TestOutgoingMails.of({
            html: `<img src="cid:${LOGO_ID}">`,
            attachments: [embeddedFile(LOGO_ID, new Uint8Array(0))],
        }));

        expect(preview.html).toBe("<img src=\"data:image/png;base64,\">");
    });

    test("an attached file is never written into the HTML, and a cid: address naming no file the mail carries is left as it stands", () =>
    {
        const html = `<img src="cid:${BADGE_ID}"><p>report.bin is attached</p>`;
        const preview = MailPreviewBuilder.previewOf(TestOutgoingMails.of({
            html: html,
            attachments: [TestOutgoingMails.attachment("report.bin")],
        }));

        expect(preview.html).toBe(html);
    });

    test("the built mail is left as it was: its HTML still names the file by its cid: address", () =>
    {
        const outgoingMail = TestOutgoingMails.of({
            html: `<img src="cid:${LOGO_ID}">`,
            attachments: [embeddedFile(LOGO_ID, Uint8Array.of(1))],
        });

        MailPreviewBuilder.previewOf(outgoingMail);

        expect(outgoingMail.html).toBe(`<img src="cid:${LOGO_ID}">`);
    });
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { MailAttachmentProblem } from "@voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailFilePlacement } from "@voltis/modules/Mail/Enums/MailFilePlacement";
import { MailAttachmentError } from "@voltis/modules/Mail/Errors/MailAttachmentError";
import { MailAttachment } from "@voltis/modules/Mail/MailAttachment";
import { MailView } from "@voltis/modules/Mail/MailView";
import type { InlineMail } from "@voltis/modules/Mail/Types/InlineMail";
import type { OutgoingAttachment } from "@voltis/modules/Mail/Types/OutgoingAttachment";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { createTestServiceContainerWith } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { UnrenderableValueError } from "@voltis/modules/View/Errors/UnrenderableValueError";
import { html } from "@voltis/modules/View/Helpers/html";
import type { Template } from "@voltis/modules/View/Template";
import type { AttributeMap } from "@voltis/modules/View/Types/AttributeMap";
import { RenderingFilesMail } from "../fixtures/mail-classes-app/modules/Rendering/Application/Mail/RenderingFilesMail";

/**
 * The files a mail carries, as its driver is handed them. A file a mail
 * view embeds, and one a mail attaches by its path, is read from the
 * disk when the mail is sent, so the driver receives bytes and never a
 * path. An embedded file is carried once however many times the HTML
 * shows it, under the id the HTML names it by, and ahead of the
 * attachments. A name taken from a file on the disk is held to the same
 * rule as a name the mail gives, so one holding a line break is refused.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

const LOGO_BYTES: Uint8Array = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 1, 2, 3);

const REPORT_TEXT: string = "%PDF-1.4 a report";

/** A mail view whose HTML is one image for each path it is given, in order. */
class ImagesMailView extends MailView<{ readonly paths: readonly string[] }>
{
    public override render(): Template
    {
        return html`<p>${ this.props.paths.map((path) => html`<img src="${ this.embed(path) }">`) }</p>`;
    }
}

/** A mail view that writes what `embed()` returns somewhere other than an attribute's whole value. */
class MisplacedEmbedMailView extends MailView<{ readonly path: string; readonly placement: "beside-text" | "between-tags" | "in-attributes" }>
{
    public override render(): Template
    {
        if (this.props.placement === "beside-text")
        {
            return html`<img src="x${ this.embed(this.props.path) }">`;
        }
        else if (this.props.placement === "between-tags")
        {
            return html`<p>${ this.embed(this.props.path) }</p>`;
        }

        return html`<img ${ this.attributes({ src: this.embed(this.props.path) } as unknown as AttributeMap) }>`;
    }
}

/** A mail view whose HTML is one image, embedded with the options it is given. */
class OptionedImageMailView extends MailView<{ readonly path: string; readonly allowsOutsideRoot: readonly boolean[] }>
{
    public override render(): Template
    {
        return html`<p>${ this.props.allowsOutsideRoot.map((allows) => html`<img src="${ this.embed(this.props.path, { allowOutsideApplicationRoot: allows }) }">`) }</p>`;
    }
}

class HandWrittenCidMailView extends MailView
{
    public override render(): Template
    {
        return html`<img src="${ "cid:made-by-hand@embedded" }">`;
    }
}

let folder: string;
let mailClassesTree: ScannedFixtureTree;

/** A folder beside the app's root, for the files outside it. */
let outsideFolder: string;

/** What sending `work` threw, failing the case when it was sent. */
async function attachmentRefusalOf(work: Promise<unknown>): Promise<MailAttachmentError>
{
    const outcome = await work.then(() => null, (failure: unknown) => failure);

    if (outcome instanceof MailAttachmentError)
    {
        return outcome;
    }

    throw new Error(`Expected MailAttachmentError, and got ${outcome === null ? "a sent mail" : String(outcome)}.`);
}

/** A wiring whose app's root folder is the case folder, so a relative path is read from there. */
async function wiringOverFolder(): Promise<MailTestWiring>
{
    return await MailTestWiring.create({ container: createTestServiceContainerWith({ basePath: folder }) });
}

/** What the driver was handed for each file, with the size standing in for the bytes. */
function describeFiles(files: readonly OutgoingAttachment[]): readonly string[]
{
    return files.map((file) => `${file.name} | ${file.mediaType} | ${file.content.byteLength} bytes | ${file.contentId === null ? "attached" : "embedded"}`);
}

beforeAll(async () =>
{
    // The real path, so no symbolic link stands between a case and its files.
    folder = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-mail-files-")));
    writeFileSync(joinPath(folder, "logo.png"), LOGO_BYTES);
    writeFileSync(joinPath(folder, "badge.png"), Uint8Array.of(9, 8, 7, 6));
    writeFileSync(joinPath(folder, "report.pdf"), REPORT_TEXT, "utf-8");

    outsideFolder = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-mail-files-outside-")));
    writeFileSync(joinPath(outsideFolder, "export.pdf"), REPORT_TEXT, "utf-8");
    writeFileSync(joinPath(outsideFolder, "logo.png"), LOGO_BYTES);

    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

afterAll(() =>
{
    rmSync(folder, { recursive: true, force: true });
    rmSync(outsideFolder, { recursive: true, force: true });
});

describe("a file a mail view embeds", () =>
{
    test("it reaches the driver as the file's bytes, named and typed from the file, under the id the HTML names it by", async () =>
    {
        const wiring = await wiringOverFolder();

        await wiring.manager.to("ada@example.test").send({ subject: "One image", html: new ImagesMailView({ paths: [joinPath(folder, "logo.png")] }) });

        const [sentMail] = wiring.driver().sentMails;
        const [embedded] = sentMail?.attachments ?? [];

        expect(sentMail?.attachments).toHaveLength(1);
        expect(embedded?.name).toBe("logo.png");
        expect(embedded?.mediaType).toBe("image/png");
        expect(embedded?.content).toEqual(LOGO_BYTES);
        expect(embedded?.contentId).toMatch(/^[0-9a-f-]{36}@embedded$/);
        expect(sentMail?.html).toBe(`<p><img src="cid:${embedded?.contentId}"></p>`);
    });

    test("a path from the app's root folder is read from there, as an absolute one is", async () =>
    {
        const wiring = await wiringOverFolder();

        await wiring.manager.to("ada@example.test").send({ subject: "Relative", html: new ImagesMailView({ paths: ["logo.png"] }) });

        expect(wiring.driver().sentMails[0]?.attachments[0]?.content).toEqual(LOGO_BYTES);
    });

    test("a file the HTML shows twice is carried once, and both places name it by the one id", async () =>
    {
        const wiring = await wiringOverFolder();
        const logoPath = joinPath(folder, "logo.png");

        await wiring.manager.to("ada@example.test").send({ subject: "Twice", html: new ImagesMailView({ paths: [logoPath, logoPath] }) });

        const [sentMail] = wiring.driver().sentMails;
        const contentId = sentMail?.attachments[0]?.contentId;

        expect(sentMail?.attachments).toHaveLength(1);
        expect(sentMail?.html).toBe(`<p><img src="cid:${contentId}"><img src="cid:${contentId}"></p>`);
    });

    test("two files are carried as two parts, in the order the HTML first shows them, each under its own id", async () =>
    {
        const wiring = await wiringOverFolder();

        await wiring.manager.to("ada@example.test").send({
            subject: "Two",
            html: new ImagesMailView({ paths: [joinPath(folder, "badge.png"), joinPath(folder, "logo.png"), joinPath(folder, "badge.png")] }),
        });

        const [sentMail] = wiring.driver().sentMails;
        const [badge, logo] = sentMail?.attachments ?? [];

        expect(sentMail?.attachments.map((file) => file.name)).toEqual(["badge.png", "logo.png"]);
        expect(badge?.contentId).not.toBe(logo?.contentId);
        expect(sentMail?.html).toBe(`<p><img src="cid:${badge?.contentId}"><img src="cid:${logo?.contentId}"><img src="cid:${badge?.contentId}"></p>`);
    });

    test("it is read when the mail is sent, so a file that changed between two sends is carried as it then stood", async () =>
    {
        const wiring = await wiringOverFolder();
        const changingPath = joinPath(folder, "changing.png");

        writeFileSync(changingPath, Uint8Array.of(1));
        await wiring.manager.to("ada@example.test").send({ subject: "Before", html: new ImagesMailView({ paths: [changingPath] }) });
        writeFileSync(changingPath, Uint8Array.of(2, 2));
        await wiring.manager.to("ada@example.test").send({ subject: "After", html: new ImagesMailView({ paths: [changingPath] }) });

        expect(wiring.driver().sentMails.map((mail) => [...(mail.attachments[0]?.content ?? [])])).toEqual([[1], [2, 2]]);
    });

    test("a file that is not there fails the mail as a missing embedded image, naming its path, and nothing is sent", async () =>
    {
        const wiring = await wiringOverFolder();
        const refused = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Missing", html: new ImagesMailView({ paths: ["nothing.png"] }) }),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.Missing);
        expect(refused.message).toStartWith("The embedded image ");
        expect(refused.message).toContain("nothing.png");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a file named on the disk with a line break and a Bcc line is refused as an invalid name when the mail is sent, since its name is taken from the file, and nothing is sent", async () =>
    {
        const wiring = await wiringOverFolder();
        const fileName = "logo\nBcc: intruder@example.test.png";

        writeFileSync(joinPath(folder, fileName), LOGO_BYTES);

        const refused = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Named", html: new ImagesMailView({ paths: [fileName] }) }),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.InvalidName);
        expect(refused.message).toContain("A line break in it would start another header of the email.");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test.each([
        ["beside other text in the attribute", "beside-text", "Can't write what embed() returns beside other text in 'src'"],
        ["between tags", "between-tags", "Can't write what embed() returns in MisplacedEmbedMailView.render"],
        ["handed to attributes()", "in-attributes", "Can't write what embed() returns in MisplacedEmbedMailView.render"],
    ] as const)("what embed() returns, written %s, fails the mail and nothing is sent", async (_label, placement, phrase) =>
    {
        const wiring = await wiringOverFolder();
        const refused = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({
                subject: "Misplaced",
                html: new MisplacedEmbedMailView({ path: joinPath(folder, "logo.png"), placement: placement }),
            }),
            UnrenderableValueError
        );

        expect(refused.message).toStartWith(phrase);
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a cid: address a view writes as text stays blocked: the mail is sent with the address replaced and a warning logged, carrying no file", async () =>
    {
        const wiring = await wiringOverFolder();
        const capture = installCapturingLogger();

        try
        {
            await wiring.manager.to("ada@example.test").send({ subject: "By hand", html: new HandWrittenCidMailView() });

            expect(wiring.driver().sentMails[0]?.html).toBe("<img src=\"about:invalid\">");
            expect(wiring.driver().sentMails[0]?.attachments).toEqual([]);
            expect((await warningsCapturedBy(capture.transport)).map((warning) => warning.context)).toEqual([
                { view: "HandWrittenCidMailView.render", attribute: "src", scheme: "cid" },
            ]);
        }
        finally
        {
            capture.restore();
        }
    });
});

describe("a file a mail attaches", () =>
{
    test("by its path it takes its name and media type from the file, unless the attachment names its own, and from bytes it is what it was given", async () =>
    {
        const wiring = await wiringOverFolder();
        const csvBytes = new TextEncoder().encode("a,b\n1,2\n");

        await wiring.manager.to("ada@example.test").send({
            subject: "Files",
            text: "See attached.",
            attachments: [
                MailAttachment.fromPath(joinPath(folder, "report.pdf")),
                MailAttachment.fromPath("report.pdf", { name: "Invoice 42.pdf", mediaType: "application/octet-stream" }),
                MailAttachment.fromBytes(csvBytes, { name: "report.csv", mediaType: "text/csv" }),
            ],
        });

        const attachments = wiring.driver().sentMails[0]?.attachments ?? [];

        expect(describeFiles(attachments)).toEqual([
            `report.pdf | application/pdf | ${REPORT_TEXT.length} bytes | attached`,
            `Invoice 42.pdf | application/octet-stream | ${REPORT_TEXT.length} bytes | attached`,
            "report.csv | text/csv | 8 bytes | attached",
        ]);
        expect(new TextDecoder().decode(attachments[0]?.content)).toBe(REPORT_TEXT);
        expect(attachments[2]?.content).toEqual(csvBytes);
    });

    test("the embedded files come first, then the attachments, each group in its own order", async () =>
    {
        const wiring = await wiringOverFolder();

        await wiring.manager.to("ada@example.test").send({
            subject: "Both kinds",
            html: new ImagesMailView({ paths: ["logo.png"] }),
            attachments: [MailAttachment.fromPath("report.pdf"), MailAttachment.fromPath("badge.png")],
        });

        expect(describeFiles(wiring.driver().sentMails[0]?.attachments ?? [])).toEqual([
            "logo.png | image/png | 7 bytes | embedded",
            `report.pdf | application/pdf | ${REPORT_TEXT.length} bytes | attached`,
            "badge.png | image/png | 4 bytes | attached",
        ]);
    });

    test("a file both embedded and attached is carried twice, once for each use", async () =>
    {
        const wiring = await wiringOverFolder();

        await wiring.manager.to("ada@example.test").send({
            subject: "Both uses",
            html: new ImagesMailView({ paths: ["logo.png"] }),
            attachments: [MailAttachment.fromPath("logo.png")],
        });

        expect(describeFiles(wiring.driver().sentMails[0]?.attachments ?? [])).toEqual([
            "logo.png | image/png | 7 bytes | embedded",
            "logo.png | image/png | 7 bytes | attached",
        ]);
    });

    test("a file that is not there fails the mail as a missing attachment, naming its path, and nothing is sent", async () =>
    {
        const wiring = await wiringOverFolder();
        const refused = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Missing", text: "t", attachments: [MailAttachment.fromPath("nothing.pdf")] }),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.Missing);
        expect(refused.message).toStartWith("The attachment ");
        expect(refused.message).toContain("nothing.pdf");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("by a path whose file is named on the disk with a line break and a Bcc line, it is refused as an invalid name when the mail is sent, since the name is taken from the file, and the same file attached under a name of its own is sent", async () =>
    {
        const wiring = await wiringOverFolder();
        const fileName = "report\nBcc: intruder@example.test.txt";

        writeFileSync(joinPath(folder, fileName), REPORT_TEXT, "utf-8");

        const refused = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Named", text: "t", attachments: [MailAttachment.fromPath(fileName)] }),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.InvalidName);
        expect(refused.message).toContain("A line break in it would start another header of the email.");
        expect(refused.message).not.toContain("intruder");
        expect(wiring.driver().sentMails).toEqual([]);

        await wiring.manager.to("ada@example.test").send({
            subject: "Named",
            text: "t",
            attachments: [MailAttachment.fromPath(fileName, { name: "report.txt" })],
        });

        expect(describeFiles(wiring.driver().sentMails[0]?.attachments ?? [])).toEqual([
            `report.txt | text/plain | ${REPORT_TEXT.length} bytes | attached`,
        ]);
    });

    test.each([
        ["an object naming a path, where a MailAttachment belongs", [{ path: "report.pdf" }], "one of its attachments is not a MailAttachment"],
        ["a path as text, where an array belongs", "report.pdf", "its attachments must be an array of MailAttachment"],
    ])("%s fails the mail and nothing is sent", async (_label, attachments, phrase) =>
    {
        const wiring = await wiringOverFolder();
        const refused = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Wrong", text: "t", attachments: attachments } as unknown as InlineMail),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.NotAnAttachment);
        expect(refused.message).toContain(phrase);
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("fromPath() refuses a path that is empty or not text where the attachment is made, before any mail is sent", () =>
    {
        for (const path of ["", "   ", 7 as unknown as string])
        {
            const refused = FailureCapture.thrown(() => MailAttachment.fromPath(path), MailAttachmentError);

            expect(refused.problem).toBe(MailAttachmentProblem.InvalidPath);
            expect(refused.message).toStartWith("MailAttachment.fromPath() takes the file's path as text");
        }
    });

    test("fromBytes() refuses content that is not bytes where the attachment is made, naming how to encode text", () =>
    {
        for (const content of ["text", [1, 2, 3], new ArrayBuffer(3), null])
        {
            const refused = FailureCapture.thrown(
                () => MailAttachment.fromBytes(content as unknown as Uint8Array, { name: "a.txt", mediaType: "text/plain" }),
                MailAttachmentError
            );

            expect(refused.problem).toBe(MailAttachmentProblem.InvalidBytes);
            expect(refused.message).toContain("Encode text with new TextEncoder().encode(text).");
        }
    });
});

describe("a mail class that carries files", () =>
{
    test("a file its layout and its content both embed is one part, its other image a second, and the files it attaches follow, each path read from the app's root folder", async () =>
    {
        const wiring = await MailTestWiring.create({ container: mailClassesTree.createContainer() });

        await wiring.manager.to("ada@example.test").send(RenderingFilesMail, {
            logoPath: "modules/Rendering/Files/logo.svg",
            badgePath: "modules/Rendering/Files/badge.svg",
            noticePath: "modules/Rendering/Files/notice.txt",
        });

        const [sentMail] = wiring.driver().sentMails;
        const [logo, badge, notice, report] = sentMail?.attachments ?? [];
        const logoOnDisk = readFileSync(joinPath(MAIL_CLASSES_APP_PATH, "modules/Rendering/Files/logo.svg"));

        expect(sentMail?.attachments.map((file) => [file.name, file.mediaType, file.contentId === null])).toEqual([
            ["logo.svg", "image/svg+xml", false],
            ["badge.svg", "image/svg+xml", false],
            ["notice.txt", "text/plain", true],
            ["report.csv", "text/csv", true],
        ]);
        expect(Buffer.from(logo?.content ?? []).equals(logoOnDisk)).toBe(true);
        expect(sentMail?.html).toContain(`<img id="layout-logo" src="cid:${logo?.contentId}" alt="Logo">`);
        expect(sentMail?.html).toContain(`<img id="content-logo" src="cid:${logo?.contentId}" alt="Logo">`);
        expect(sentMail?.html).toContain(`<img id="content-badge" src="cid:${badge?.contentId}" alt="Badge">`);
        expect(new TextDecoder().decode(notice?.content)).toBe("The notice a mail attaches by its path.\n");
        expect(new TextDecoder().decode(report?.content)).toBe("a,b\n1,2\n");
    });
});

describe("a file outside the application's root folder", () =>
{
    test("an attachment by a path outside the root is refused unless the call allows it, and the driver is handed nothing", async () =>
    {
        const wiring = await wiringOverFolder();
        const outsidePath = joinPath(outsideFolder, "export.pdf");
        const refusal = await attachmentRefusalOf(wiring.manager.to("ada@example.test").send({
            subject: "Export",
            text: "Attached.",
            attachments: [MailAttachment.fromPath(outsidePath)],
        }));

        expect(refusal.problem).toBe(MailAttachmentProblem.OutsideApplicationRoot);
        expect(wiring.driver().sentMails).toEqual([]);

        await wiring.manager.to("ada@example.test").send({
            subject: "Export",
            text: "Attached.",
            attachments: [MailAttachment.fromPath(outsidePath, { allowOutsideApplicationRoot: true })],
        });

        expect(describeFiles(wiring.driver().sentMails[0]?.attachments ?? [])).toEqual([
            `export.pdf | application/pdf | ${REPORT_TEXT.length} bytes | attached`,
        ]);
    });

    test("a relative path that climbs out of the root with .. is refused the same way", async () =>
    {
        const wiring = await wiringOverFolder();
        const climbingPath = joinPath("..", basename(outsideFolder), "export.pdf");
        const refusal = await attachmentRefusalOf(wiring.manager.to("ada@example.test").send({
            subject: "Export",
            text: "Attached.",
            attachments: [MailAttachment.fromPath(climbingPath)],
        }));

        expect(refusal.problem).toBe(MailAttachmentProblem.OutsideApplicationRoot);
    });

    test("an embedded image outside the root is refused unless embed() allows it", async () =>
    {
        const wiring = await wiringOverFolder();
        const outsideLogo = joinPath(outsideFolder, "logo.png");
        const refusal = await attachmentRefusalOf(wiring.manager.to("ada@example.test").send({
            subject: "Logo",
            text: "Logo.",
            html: new ImagesMailView({ paths: [outsideLogo] }),
        }));

        expect(refusal.problem).toBe(MailAttachmentProblem.OutsideApplicationRoot);

        await wiring.manager.to("ada@example.test").send({
            subject: "Logo",
            text: "Logo.",
            html: new OptionedImageMailView({ path: outsideLogo, allowsOutsideRoot: [true] }),
        });

        expect(describeFiles(wiring.driver().sentMails[0]?.attachments ?? [])).toEqual([
            `logo.png | image/png | ${LOGO_BYTES.byteLength} bytes | embedded`,
        ]);
    });

    test("one file embedded twice, once with the option and once without, is carried once and read, since one call allowed it", async () =>
    {
        const wiring = await wiringOverFolder();

        await wiring.manager.to("ada@example.test").send({
            subject: "Logo",
            text: "Logo.",
            html: new OptionedImageMailView({ path: joinPath(outsideFolder, "logo.png"), allowsOutsideRoot: [false, true] }),
        });

        expect(wiring.driver().sentMails[0]?.attachments).toHaveLength(1);
    });

    test("fromPath() reads the file from inside the root unless the option is exactly true, so a value that only looks like a yes allows nothing", () =>
    {
        expect(MailAttachment.fromPath("report.pdf").source).toEqual({
            kind: "path", path: "report.pdf", placement: MailFilePlacement.InsideApplicationRoot,
        });
        expect(MailAttachment.fromPath("report.pdf", { allowOutsideApplicationRoot: true }).source).toEqual({
            kind: "path", path: "report.pdf", placement: MailFilePlacement.Anywhere,
        });
        expect(MailAttachment.fromPath("report.pdf", { allowOutsideApplicationRoot: "yes" as unknown as boolean }).source).toEqual({
            kind: "path", path: "report.pdf", placement: MailFilePlacement.InsideApplicationRoot,
        });
    });
});

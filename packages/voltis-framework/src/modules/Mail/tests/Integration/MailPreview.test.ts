import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { MailContentProblem } from "#voltis/modules/Mail/Enums/MailContentProblem";
import { MailClosedError } from "#voltis/modules/Mail/Errors/MailClosedError";
import { MailContentError } from "#voltis/modules/Mail/Errors/MailContentError";
import { MailInTransactionError } from "#voltis/modules/Mail/Errors/MailInTransactionError";
import { MailAttachment } from "#voltis/modules/Mail/MailAttachment";
import { MailView } from "#voltis/modules/Mail/MailView";
import type { InlineMail } from "#voltis/modules/Mail/Types/InlineMail";
import type { MailPreview } from "#voltis/modules/Mail/Types/MailPreview";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { runInEndingTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { html } from "#voltis/modules/View/Helpers/html";
import type { Template } from "#voltis/modules/View/Template";
import { WelcomeMail } from "../fixtures/mail-classes-app/modules/Greetings/Application/Mail/WelcomeMail";
import { GreetingWording } from "../fixtures/mail-classes-app/modules/Greetings/Application/Services/GreetingWording";

/**
 * `preview()` builds a mail exactly as `send()` would and hands it back
 * in place of sending it, for a page of the app's own to show. Nothing
 * leaves the app: no driver is handed the mail, no event is dispatched
 * and no history row is written, which is also why a preview is allowed
 * inside a database transaction, where a send is not.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

const LOGO_BYTES: Uint8Array = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 1, 2, 3);

/**
 * A mail view that shows the logo at `logoPath` under a greeting. The
 * logo is in a temporary folder outside the application's root, so the
 * view allows that, as an application's view would.
 */
class LogoMailView extends MailView<{ readonly logoPath: string }>
{
    public override render(): Template
    {
        return html`<p style="margin: 0;">Hello</p><img src="${ this.embed(this.props.logoPath, { allowOutsideApplicationRoot: true }) }">`;
    }
}

let folder: string;
let mailClassesTree: ScannedFixtureTree;

const fakeDatabases: FakeDatabase[] = [];

/** A fake database the case's teardown releases. */
function fakeDatabase(): FakeDatabase
{
    const database = FakeDatabase.create();

    fakeDatabases.push(database);

    return database;
}

/** An inline mail with every part a preview shows: a subject to normalise, both bodies, an embedded logo, an attachment and a header. */
function mailWithEveryPart(): InlineMail
{
    return {
        subject: " A\npreview ",
        text: "plain",
        html: new LogoMailView({ logoPath: joinPath(folder, "logo.png") }),
        attachments: [MailAttachment.fromBytes(new Uint8Array(9), { name: "nine.bin", mediaType: "application/octet-stream" })],
        headers: { "X-Campaign": "spring" },
    };
}

beforeAll(async () =>
{
    // A fake database logs its shutdown when it is released.
    ensureTestLoggerBootstrapped();

    // The real path, so no symbolic link stands between a case and its files.
    folder = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-mail-preview-")));
    writeFileSync(joinPath(folder, "logo.png"), LOGO_BYTES);

    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

afterEach(async () =>
{
    for (const database of fakeDatabases.splice(0))
    {
        await database.release();
    }
});

afterAll(() =>
{
    rmSync(folder, { recursive: true, force: true });
});

describe("Mail.to(...).preview() — what it resolves with", () =>
{
    test("the mail as send() would build it: its subject normalised, the config's sender, the people the call named, the text body and the headers", async () =>
    {
        const wiring = await MailTestWiring.create();
        const preview = await wiring.manager.to({ address: "ada@example.test", name: "Ada" }).cc("copied@example.test").preview(mailWithEveryPart());

        expect(preview.subject).toBe("A preview");
        expect(preview.from).toEqual({ address: "hello@example.test", name: "Example" });
        expect(preview.to).toEqual([{ address: "ada@example.test", name: "Ada" }]);
        expect(preview.cc).toEqual([{ address: "copied@example.test", name: null }]);
        expect(preview.bcc).toEqual([]);
        expect(preview.text).toBe("plain");
        expect(preview.headers).toEqual([{ name: "X-Campaign", value: "spring" }]);
    });

    test("a file a mail view embeds is written into the previewed HTML as a data: address a browser can show, with no cid: address left", async () =>
    {
        const wiring = await MailTestWiring.create();
        const preview = await wiring.manager.to("ada@example.test").preview(mailWithEveryPart());

        expect(preview.html).toBe(`<p style="margin: 0;">Hello</p><img src="data:image/png;base64,${Buffer.from(LOGO_BYTES).toString("base64")}">`);
    });

    test("each file the mail would carry is described, the embedded one first, and none is handed over", async () =>
    {
        const wiring = await MailTestWiring.create();
        const preview = await wiring.manager.to("ada@example.test").preview(mailWithEveryPart());

        expect(preview.files).toEqual([
            { name: "logo.png", mediaType: "image/png", sizeInBytes: 7, isEmbedded: true },
            { name: "nine.bin", mediaType: "application/octet-stream", sizeInBytes: 9, isEmbedded: false },
        ]);
    });

    test("a mail class is built by the container with its dependency and its props, as it is for a send", async () =>
    {
        const wiring = await MailTestWiring.create({ container: mailClassesTree.createContainer() });
        const preview = await wiring.manager.to("ada@example.test").preview(WelcomeMail, { name: "Ada" });

        expect(preview.subject).toBe("Welcome, Ada");
        expect(preview.html).toContain("Hello Ada");
        expect(preview.text).toStartWith("Hello Ada");
        expect(preview.files).toEqual([]);
    });

    test("what a preview shows is what a send of the same mail hands the driver, apart from the embedded file's address", async () =>
    {
        const wiring = await MailTestWiring.create();
        const preview = await wiring.manager.to("ada@example.test").replyTo("replies@example.test").preview(mailWithEveryPart());

        await wiring.manager.to("ada@example.test").replyTo("replies@example.test").send(mailWithEveryPart());

        const [sentMail] = wiring.driver().sentMails;
        const sentAsPreviewed: Omit<MailPreview, "html" | "files"> = {
            subject: sentMail?.subject ?? "",
            from: sentMail?.from ?? { address: "", name: null },
            to: sentMail?.to ?? [],
            cc: sentMail?.cc ?? [],
            bcc: sentMail?.bcc ?? [],
            replyTo: sentMail?.replyTo ?? [],
            text: sentMail?.text ?? null,
            headers: sentMail?.headers ?? [],
        };

        expect({ ...preview, html: undefined, files: undefined }).toEqual({ ...sentAsPreviewed, html: undefined, files: undefined });
        expect(sentMail?.html).toBe(`<p style="margin: 0;">Hello</p><img src="cid:${sentMail?.attachments[0]?.contentId}">`);
    });
});

describe("Mail.to(...).preview() — nothing leaves the app", () =>
{
    test("no driver is handed the mail, no event is dispatched, and a preview holds no message id", async () =>
    {
        const wiring = await MailTestWiring.create();
        const preview = await wiring.manager.to("ada@example.test").preview(mailWithEveryPart());

        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
        expect(Object.keys(preview)).not.toContain("messageId");
    });

    test("with the mail history on, a preview writes no row, where a send of the same mail writes one", async () =>
    {
        const database = fakeDatabase();
        const wiring = await MailTestWiring.create({ database: database, mail: { history: { enabled: true } } });

        await wiring.manager.to("ada@example.test").preview({ subject: "Previewed", text: "t" });

        expect(database.statements()).toEqual([]);

        await wiring.manager.to("ada@example.test").send({ subject: "Sent", text: "t" });

        expect(database.statements()).toHaveLength(1);
    });

    test("a send after a preview still hands the driver one mail and dispatches one event", async () =>
    {
        const wiring = await MailTestWiring.create();

        await wiring.manager.to("ada@example.test").preview({ subject: "Previewed", text: "t" });
        await wiring.manager.to("ada@example.test").send({ subject: "Really sent", text: "t" });

        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Really sent"]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);
    });
});

describe("Mail.to(...).preview() — where it is allowed and what it refuses", () =>
{
    test("inside a database transaction a preview resolves, where a send of the same mail is refused", async () =>
    {
        const database = fakeDatabase();
        const wiring = await MailTestWiring.create({ database: database });
        const insideTheTransaction = await database.manager.connection().transaction(async () =>
        {
            return {
                previewedSubject: (await wiring.manager.to("ada@example.test").preview({ subject: "Inside", text: "t" })).subject,
                sendRefusal: await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send({ subject: "Inside", text: "t" })),
            };
        });

        expect(insideTheTransaction.previewedSubject).toBe("Inside");
        expect(insideTheTransaction.sendRefusal).toBeInstanceOf(MailInTransactionError);
    });

    test("a mail that cannot be built throws from preview() as it would from send(), and dispatches no event", async () =>
    {
        const wiring = await MailTestWiring.create();
        const refused = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").preview({ subject: "  ", text: "t" }),
            MailContentError
        );

        expect(refused.problem).toBe(MailContentProblem.EmptySubject);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a preview asked for by work that outlived its request is refused, naming the preview", async () =>
    {
        const wiring = await MailTestWiring.create();
        let previewAfterTheRequest: Promise<unknown> = Promise.resolve(null);

        await runInEndingTestRequestScope(async () =>
        {
            previewAfterTheRequest = (async (): Promise<unknown> =>
            {
                await Bun.sleep(20);

                return await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").preview({ subject: "Too late", text: "t" }));
            })();
        });

        const refused = await previewAfterTheRequest;

        expect(refused).toBeInstanceOf(RequestScopeEndedError);
        expect((refused as Error).message).toStartWith("The preview of an inline mail was refused: its request scope had already ended");
    });

    test("once the Mail module has closed, a preview is refused as a send is, before the mail class is built", async () =>
    {
        const wiring = await MailTestWiring.create({ container: mailClassesTree.createContainer() });

        GreetingWording.resetBuiltCount();
        await wiring.manager.close();

        const classRefusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").preview(WelcomeMail, { name: "Ada" }),
            MailClosedError
        );
        const inlineRefusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").preview({ subject: "Too late", text: "t" }),
            MailClosedError
        );

        expect(classRefusal.message).toStartWith("The mail 'WelcomeMail' cannot be sent, queued or previewed");
        expect(inlineRefusal.mailName).not.toBe(classRefusal.mailName);
        // The mail class's dependency was never built: the refusal comes before any of the mail's own code.
        expect(GreetingWording.builtCount).toBe(0);
    });
});

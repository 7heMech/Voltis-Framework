import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { MailFileReader } from "#voltis/modules/Mail/Composition/MailFileReader";
import { MailAttachmentProblem } from "#voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailFilePlacement } from "#voltis/modules/Mail/Enums/MailFilePlacement";
import { MailAttachmentError } from "#voltis/modules/Mail/Errors/MailAttachmentError";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

/** The ellipsis (…) an error message writes before a long path, to show the path's start was cut off. */
const ELLIPSIS: string = "\u2026";

/**
 * Reading a file an email carries from the local disk. The path is the
 * application's own code's to give, but what is at a path can change
 * under it, so these cases pin that only a regular file reached with no
 * symbolic link on the way is ever read: a link put where a file was
 * expected, or on the way to it, cannot attach the file it points to.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

/** A process running as root reads a file whatever its mode, so the permission cases cannot be set up. */
const permissionTest = test.skipIf(process.getuid?.() === 0);

const NUL: string = String.fromCodePoint(0x00);

const LARGE_FILE_BYTES: number = 64 * 1024 * 1024;

/**
 * The folder every case builds its files in, at its real path, so no
 * link is on the way to it: the operating system's own temporary folder
 * is itself reached through one on some systems.
 */
let folder: string;

/** The application's root folder, inside `folder`. */
let applicationRoot: string;

function writeFixtureFile(absolutePath: string, contents: string | Uint8Array): void
{
    mkdirSync(dirnamePath(absolutePath), { recursive: true });
    writeFileSync(absolutePath, contents);
}

/** The refusal reading `path` gives, failing the case when the file is read. */
async function refusalOf(
    reader: MailFileReader,
    path: unknown,
    usage: string = "attachment",
    placement: MailFilePlacement = MailFilePlacement.InsideApplicationRoot
): Promise<MailAttachmentError>
{
    const outcome = await reader.read(path, usage, placement).then(
        () => null,
        (refusal: unknown) => refusal
    );

    if (outcome instanceof MailAttachmentError)
    {
        return outcome;
    }

    throw new Error(`Expected MailAttachmentError for ${JSON.stringify(path) ?? String(path)}, and got ${outcome === null ? "the file" : String(outcome)}.`);
}

beforeEach(() =>
{
    folder = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-mail-file-reader-")));
    applicationRoot = joinPath(folder, "app");

    writeFixtureFile(joinPath(applicationRoot, "storage", "report.pdf"), "%PDF-1.4 report");
    writeFixtureFile(joinPath(applicationRoot, "public", "img", "logo.png"), Uint8Array.of(0x89, 0x50, 0x4E, 0x47, 1, 2, 3));
    writeFixtureFile(joinPath(folder, "outside", "secret.txt"), "outside the application");
});

afterEach(() =>
{
    rmSync(folder, { recursive: true, force: true });
});

describe("MailFileReader.read — a path outside the application's root folder", () =>
{
    // Regression: a relative path could climb out of the application's root
    // folder, so a path built from a value, such as "../" from a user's
    // input, read any file the process could read.
    test.each([
        ["a relative path that climbs out with ..", "../outside/secret.txt"],
        ["a relative path that climbs out from deeper in", "storage/../../outside/secret.txt"],
        ["an absolute path elsewhere on the host", "OUTSIDE_ABSOLUTE"],
        ["a folder beside the root whose name begins with the root's", "../app-other/report.pdf"],
    ])("%s is refused as outside the root, naming the option that allows it", async (_label, givenPath) =>
    {
        writeFixtureFile(joinPath(folder, "app-other", "report.pdf"), "beside the application");

        const path = givenPath === "OUTSIDE_ABSOLUTE" ? joinPath(folder, "outside", "secret.txt") : givenPath;
        const refusal = await refusalOf(new MailFileReader(applicationRoot), path);

        expect(refusal.problem).toBe(MailAttachmentProblem.OutsideApplicationRoot);
        expect(refusal.message).toContain("its path is outside the application's root folder");
        expect(refusal.message).toContain("{ allowOutsideApplicationRoot: true }");
    });

    test("a path outside the root that names nothing is refused as outside, never as missing, so a refused path says nothing of what is there", async () =>
    {
        const refusal = await refusalOf(new MailFileReader(applicationRoot), "../no-such-file.txt");

        expect(refusal.problem).toBe(MailAttachmentProblem.OutsideApplicationRoot);
    });

    test("with the placement anywhere, a file outside the root is read, by a relative path and an absolute one", async () =>
    {
        const reader = new MailFileReader(applicationRoot);
        const relative = await reader.read("../outside/secret.txt", "attachment", MailFilePlacement.Anywhere);
        const absolute = await reader.read(joinPath(folder, "outside", "secret.txt"), "attachment", MailFilePlacement.Anywhere);

        expect(new TextDecoder().decode(relative.bytes)).toBe("outside the application");
        expect(absolute.fileName).toBe("secret.txt");
    });

    test("with the placement anywhere, the link checks still hold outside the root", async () =>
    {
        symlinkSync(joinPath(folder, "outside", "secret.txt"), joinPath(folder, "outside", "link-to-secret.txt"));

        const refusal = await refusalOf(new MailFileReader(applicationRoot), "../outside/link-to-secret.txt", "attachment", MailFilePlacement.Anywhere);

        expect(refusal.problem).toBe(MailAttachmentProblem.Missing);
    });

    test("a path that climbs out and back in again is inside, and read", async () =>
    {
        const content = await new MailFileReader(applicationRoot).read("../app/storage/report.pdf", "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(content.fileName).toBe("report.pdf");
    });

    test("an absolute path holding .. segments is judged where they lead: out of the root is refused as outside, and back in is read", async () =>
    {
        // Each starts with the root's own path, so only resolving the ..
        // segments before the root lock tells the two apart.
        const reader = new MailFileReader(applicationRoot);
        const climbingOut = await refusalOf(reader, `${applicationRoot}/../outside/secret.txt`);
        const climbingBackIn = await reader.read(`${applicationRoot}/storage/../storage/report.pdf`, "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(climbingOut.problem).toBe(MailAttachmentProblem.OutsideApplicationRoot);
        expect(climbingBackIn.fileName).toBe("report.pdf");
        expect(new TextDecoder().decode(climbingBackIn.bytes)).toBe("%PDF-1.4 report");
    });

    test("an application root reached through a link counts as inside, by its real path and by the path it was started from", async () =>
    {
        const linkedRoot = joinPath(folder, "current");

        symlinkSync(applicationRoot, linkedRoot);

        const reader = new MailFileReader(linkedRoot);
        const relative = await reader.read("storage/report.pdf", "attachment", MailFilePlacement.InsideApplicationRoot);
        const byRealPath = await reader.read(joinPath(applicationRoot, "storage", "report.pdf"), "attachment", MailFilePlacement.InsideApplicationRoot);
        // Named through the link, it is inside, and refused for the link on the way, as before.
        const throughLink = await refusalOf(reader, joinPath(linkedRoot, "storage", "report.pdf"));

        expect(relative.fileName).toBe("report.pdf");
        expect(byRealPath.fileName).toBe("report.pdf");
        expect(throughLink.problem).toBe(MailAttachmentProblem.ReachedThroughLink);
    });
});

describe("MailFileReader.read — a regular file", () =>
{
    test("a relative path is read from the application's root folder, with the file's own name and the media type of its extension", async () =>
    {
        const content = await new MailFileReader(applicationRoot).read("storage/report.pdf", "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(new TextDecoder().decode(content.bytes)).toBe("%PDF-1.4 report");
        expect(content.fileName).toBe("report.pdf");
        expect(content.mediaType).toBe("application/pdf");
    });

    test("an absolute path inside the application's root folder is read as it is", async () =>
    {
        const content = await new MailFileReader(applicationRoot).read(
            joinPath(applicationRoot, "storage", "report.pdf"),
            "attachment",
            MailFilePlacement.InsideApplicationRoot
        );

        expect(new TextDecoder().decode(content.bytes)).toBe("%PDF-1.4 report");
    });

    test("a path with .. in it is resolved before it is read, for a relative path and an absolute one", async () =>
    {
        const reader = new MailFileReader(applicationRoot);
        const relative = await reader.read("public/../storage/./report.pdf", "attachment", MailFilePlacement.InsideApplicationRoot);
        const absolute = await reader.read(joinPath(applicationRoot, "public", "..", "storage", "report.pdf"), "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(relative.fileName).toBe("report.pdf");
        expect(new TextDecoder().decode(absolute.bytes)).toBe("%PDF-1.4 report");
    });

    test("the bytes are the file's own, a binary file's unchanged", async () =>
    {
        const content = await new MailFileReader(applicationRoot).read("public/img/logo.png", "embedded image", MailFilePlacement.InsideApplicationRoot);

        expect([...content.bytes]).toEqual([0x89, 0x50, 0x4E, 0x47, 1, 2, 3]);
        expect(content.mediaType).toBe("image/png");
    });

    test("the media type has no parameters, and a file whose extension names no type is application/octet-stream", async () =>
    {
        writeFixtureFile(joinPath(applicationRoot, "storage", "notes.txt"), "notes");
        writeFixtureFile(joinPath(applicationRoot, "storage", "data.voltisunknown"), "data");
        writeFixtureFile(joinPath(applicationRoot, "storage", "no-extension"), "data");

        const reader = new MailFileReader(applicationRoot);

        expect((await reader.read("storage/notes.txt", "attachment", MailFilePlacement.InsideApplicationRoot)).mediaType).toBe("text/plain");
        expect((await reader.read("storage/data.voltisunknown", "attachment", MailFilePlacement.InsideApplicationRoot)).mediaType).toBe("application/octet-stream");
        expect((await reader.read("storage/no-extension", "attachment", MailFilePlacement.InsideApplicationRoot)).mediaType).toBe("application/octet-stream");
    });

    test("an empty file is read as no bytes, not refused", async () =>
    {
        writeFixtureFile(joinPath(applicationRoot, "storage", "empty.txt"), "");

        const content = await new MailFileReader(applicationRoot).read("storage/empty.txt", "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(content.bytes.byteLength).toBe(0);
        expect(content.fileName).toBe("empty.txt");
    });

    test("a file whose name holds spaces, an emoji and accented letters is read, and named as it is on the disk", async () =>
    {
        const fileName = "Rechnung März \u{1F642}.pdf";

        writeFixtureFile(joinPath(applicationRoot, "storage", fileName), "invoice");

        const content = await new MailFileReader(applicationRoot).read(`storage/${fileName}`, "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(content.fileName).toBe(fileName);
        expect(new TextDecoder().decode(content.bytes)).toBe("invoice");
    });

    test("one reader reads file after file from the same root", async () =>
    {
        const reader = new MailFileReader(applicationRoot);
        const names = [
            (await reader.read("storage/report.pdf", "attachment", MailFilePlacement.InsideApplicationRoot)).fileName,
            (await reader.read("public/img/logo.png", "embedded image", MailFilePlacement.InsideApplicationRoot)).fileName,
            (await reader.read("storage/report.pdf", "attachment", MailFilePlacement.InsideApplicationRoot)).fileName,
        ];

        expect(names).toEqual(["report.pdf", "logo.png", "report.pdf"]);
    });

    slowTest("a large file is read whole into memory, its first and last bytes where they were written", async () =>
    {
        const largeContent = new Uint8Array(LARGE_FILE_BYTES);

        largeContent[0] = 0x4C;
        largeContent[LARGE_FILE_BYTES - 1] = 0x45;
        writeFixtureFile(joinPath(applicationRoot, "storage", "large.bin"), largeContent);

        const content = await new MailFileReader(applicationRoot).read("storage/large.bin", "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(content.bytes.byteLength).toBe(LARGE_FILE_BYTES);
        expect(content.bytes[0]).toBe(0x4C);
        expect(content.bytes[LARGE_FILE_BYTES - 1]).toBe(0x45);
    }, 60_000);
});

describe("MailFileReader.read — a path that is not one", () =>
{
    test("a path that is not text, is empty, or is only white space is refused as an invalid path, the message naming what the file is for", async () =>
    {
        const reader = new MailFileReader(applicationRoot);

        for (const badPath of [undefined, null, 42, true, ["storage/report.pdf"], { path: "storage/report.pdf" }, "", "   ", "\t\n"])
        {
            const refusal = await refusalOf(reader, badPath, "embedded image");

            expect(refusal.problem).toBe(MailAttachmentProblem.InvalidPath);
            expect(refusal.message).toBe("The path of an embedded image must be text, and not empty.");
        }
    });

    test("a path holding a NUL is refused as an invalid path, before the disk is asked: a NUL ends a path early for the system beneath", async () =>
    {
        const reader = new MailFileReader(applicationRoot);
        const refusal = await refusalOf(reader, `storage/report.pdf${NUL}.txt`);

        expect(refusal.problem).toBe(MailAttachmentProblem.InvalidPath);
        expect((await refusalOf(reader, `${NUL}`)).problem).toBe(MailAttachmentProblem.InvalidPath);
    });
});

describe("MailFileReader.read — nothing that can be read is at the path", () =>
{
    test("a path no file is at is refused as missing, the message quoting the path and saying the file must be on the host that sends", async () =>
    {
        const refusal = await refusalOf(new MailFileReader(applicationRoot), "storage/nothing.pdf");

        expect(refusal.problem).toBe(MailAttachmentProblem.Missing);
        expect(refusal.message).toStartWith("The attachment \"storage/nothing.pdf\" cannot be read: no file is at that path on this host.");
        expect(refusal.message).toContain("which for a queued mail is a queue worker");
    });

    test("a directory is refused as missing, never read", async () =>
    {
        const reader = new MailFileReader(applicationRoot);

        expect((await refusalOf(reader, "storage")).problem).toBe(MailAttachmentProblem.Missing);
        expect((await refusalOf(reader, joinPath(applicationRoot, "public", "img"))).problem).toBe(MailAttachmentProblem.Missing);
        expect((await refusalOf(reader, ".")).problem).toBe(MailAttachmentProblem.Missing);
    });

    test("a path that treats a file as a folder is refused as missing", async () =>
    {
        const reader = new MailFileReader(applicationRoot);

        expect((await refusalOf(reader, "storage/report.pdf/inner.pdf")).problem).toBe(MailAttachmentProblem.Missing);
    });

    test("an application root that does not exist refuses every relative path as missing", async () =>
    {
        const refusal = await refusalOf(new MailFileReader(joinPath(folder, "no-such-app")), "storage/report.pdf");

        expect(refusal.problem).toBe(MailAttachmentProblem.Missing);
    });

    test("a missing path holding a line break is quoted on one line, so the message cannot be made to look like two", async () =>
    {
        const refusal = await refusalOf(new MailFileReader(applicationRoot), "storage/nothing\r\nInjected: line.pdf");

        expect(refusal.problem).toBe(MailAttachmentProblem.Missing);
        expect(refusal.message).toContain("\"storage/nothing Injected: line.pdf\"");
        expect(refusal.message.includes("\n")).toBe(false);
    });

    // Regression: a long path was cut to its start, so the message named a
    // folder that exists and left out the file that does not.
    test("a long missing path is quoted by its last 160 characters after an ellipsis, so the file is named", async () =>
    {
        const longPath = `storage/${"deeper/".repeat(40)}missing-report.pdf`;
        const refusal = await refusalOf(new MailFileReader(applicationRoot), longPath);

        expect(refusal.problem).toBe(MailAttachmentProblem.Missing);
        expect(refusal.message).toContain(`"${ELLIPSIS}${longPath.slice(-160)}"`);
        expect(refusal.message).toContain("missing-report.pdf");
        expect(refusal.message).not.toContain("storage/");
    });

    test("a path of 160 characters is quoted whole, with no ellipsis", async () =>
    {
        const path160 = `storage/${"n".repeat(160 - "storage/".length - ".pdf".length)}.pdf`;
        const refusal = await refusalOf(new MailFileReader(applicationRoot), path160);

        expect(path160).toHaveLength(160);
        expect(refusal.message).toContain(`"${path160}"`);
        expect(refusal.message).not.toContain(ELLIPSIS);
    });
});

describe("MailFileReader.read — symbolic links", () =>
{
    test("a symbolic link to a file is refused as missing: the link is not followed to the file it points to", async () =>
    {
        symlinkSync(joinPath(folder, "outside", "secret.txt"), joinPath(applicationRoot, "storage", "link-to-secret.txt"));
        symlinkSync(joinPath(applicationRoot, "storage", "report.pdf"), joinPath(applicationRoot, "storage", "link-to-report.pdf"));

        const reader = new MailFileReader(applicationRoot);

        expect((await refusalOf(reader, "storage/link-to-secret.txt")).problem).toBe(MailAttachmentProblem.Missing);
        expect((await refusalOf(reader, "storage/link-to-report.pdf")).problem).toBe(MailAttachmentProblem.Missing);
    });

    test("a symbolic link that points at nothing is refused as missing", async () =>
    {
        symlinkSync(joinPath(folder, "gone.txt"), joinPath(applicationRoot, "storage", "dangling.txt"));

        expect((await refusalOf(new MailFileReader(applicationRoot), "storage/dangling.txt")).problem).toBe(MailAttachmentProblem.Missing);
    });

    test("a file whose folder is a symbolic link is refused as reached through a link, for a relative path and an absolute one", async () =>
    {
        symlinkSync(joinPath(folder, "outside"), joinPath(applicationRoot, "linked-folder"));

        const reader = new MailFileReader(applicationRoot);
        const relative = await refusalOf(reader, "linked-folder/secret.txt");
        const absolute = await refusalOf(reader, joinPath(applicationRoot, "linked-folder", "secret.txt"));

        expect(relative.problem).toBe(MailAttachmentProblem.ReachedThroughLink);
        expect(relative.message).toStartWith("The attachment \"linked-folder/secret.txt\" cannot be read: its path leads through a symbolic link");
        expect(absolute.problem).toBe(MailAttachmentProblem.ReachedThroughLink);
    });

    test("a link several folders above the file is still found", async () =>
    {
        writeFixtureFile(joinPath(folder, "outside", "deep", "deeper", "file.txt"), "deep");
        symlinkSync(joinPath(folder, "outside"), joinPath(applicationRoot, "linked-folder"));

        const refusal = await refusalOf(new MailFileReader(applicationRoot), "linked-folder/deep/deeper/file.txt");

        expect(refusal.problem).toBe(MailAttachmentProblem.ReachedThroughLink);
    });

    test("an application root that is itself reached through a link is allowed, as a deployment's current release is", async () =>
    {
        const linkedRoot = joinPath(folder, "current");

        symlinkSync(applicationRoot, linkedRoot);

        const content = await new MailFileReader(linkedRoot).read("storage/report.pdf", "attachment", MailFilePlacement.InsideApplicationRoot);

        expect(new TextDecoder().decode(content.bytes)).toBe("%PDF-1.4 report");
    });

    test("under a linked application root, a link inside the application is still refused", async () =>
    {
        const linkedRoot = joinPath(folder, "current");

        symlinkSync(applicationRoot, linkedRoot);
        symlinkSync(joinPath(folder, "outside"), joinPath(applicationRoot, "linked-folder"));

        const refusal = await refusalOf(new MailFileReader(linkedRoot), "linked-folder/secret.txt");

        expect(refusal.problem).toBe(MailAttachmentProblem.ReachedThroughLink);
    });

    test("an absolute path written through the linked root is refused: an absolute path is the path the file is really at", async () =>
    {
        const linkedRoot = joinPath(folder, "current");

        symlinkSync(applicationRoot, linkedRoot);

        const refusal = await refusalOf(new MailFileReader(linkedRoot), joinPath(linkedRoot, "storage", "report.pdf"));

        expect(refusal.problem).toBe(MailAttachmentProblem.ReachedThroughLink);
        expect(refusal.message).toContain("Give the path the file is really at.");
    });
});

describe("MailFileReader.read — a file the disk refuses", () =>
{
    permissionTest("a file this process may not read is refused as unreadable, with the disk's own error as the cause", async () =>
    {
        const lockedPath = joinPath(applicationRoot, "storage", "locked.pdf");

        writeFixtureFile(lockedPath, "locked");
        chmodSync(lockedPath, 0o000);

        const refusal = await refusalOf(new MailFileReader(applicationRoot), "storage/locked.pdf");

        expect(refusal.problem).toBe(MailAttachmentProblem.Unreadable);
        expect(refusal.message).toStartWith("The attachment \"storage/locked.pdf\" cannot be read: ");
        expect(refusal.cause).toBeDefined();
    });

    permissionTest("a file in a folder this process may not enter is refused as unreadable, not as missing", async () =>
    {
        const lockedFolder = joinPath(applicationRoot, "locked-folder");

        writeFixtureFile(joinPath(lockedFolder, "inside.pdf"), "inside");
        chmodSync(lockedFolder, 0o000);

        try
        {
            const refusal = await refusalOf(new MailFileReader(applicationRoot), "locked-folder/inside.pdf");

            expect(refusal.problem).toBe(MailAttachmentProblem.Unreadable);
        }
        finally
        {
            // The folder must be enterable again for the teardown to remove it.
            chmodSync(lockedFolder, 0o700);
        }
    });

    test("a path longer than the system takes is refused as unreadable, quoting its end, with the system's own message cut short", async () =>
    {
        const overlongPath = `storage/${"n".repeat(5_000)}.pdf`;
        const refusal = await refusalOf(new MailFileReader(applicationRoot), overlongPath);

        expect(refusal.problem).toBe(MailAttachmentProblem.Unreadable);
        expect(refusal.message).toStartWith(`The attachment "${ELLIPSIS}${overlongPath.slice(-160)}" cannot be read: `);
        // The system's message repeats the whole path; the error keeps 300 characters of it.
        expect(refusal.message.length).toBeLessThan(600);
        expect(refusal.cause).toBeDefined();
    });
});

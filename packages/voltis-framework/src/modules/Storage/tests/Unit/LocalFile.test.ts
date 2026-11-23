import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { PublicFolderBuilder } from "@voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";
import { LocalFile } from "@voltis/modules/Storage/LocalFile";

/**
 * `LocalFile` is the one wrapper the framework serves a file through. A
 * public file is served only when `describe()` finds a regular file at
 * its path: a folder, a link, or nothing at all is `missing`, so a link
 * put where a file was can never hand out what it points to. Any other
 * failure, a permission error say, is thrown, since that is a fault to
 * fix and not an absent file.
 */

const MODIFIED_AT = Instant.fromEpochMilliseconds(1_700_000_000_123);

/** A folder to write files in, at its real path, since the temp folder may itself be reached through a link. */
function folder(): PublicFolderBuilder
{
    return PublicFolderBuilder.create();
}

function fileAt(builder: PublicFolderBuilder, relativePath: string): LocalFile
{
    return new LocalFile(builder.pathOf(relativePath));
}

describe("LocalFile", () =>
{
    afterEach(() =>
    {
        PublicFolderBuilder.removeAll();
    });

    describe("describe()", () =>
    {
        test("finds a regular file, with its size in bytes and its modification time to the millisecond", async () =>
        {
            const builder = folder().file("café.txt", "café", { modifiedAt: MODIFIED_AT });

            const description = await fileAt(builder, "café.txt").describe();

            expect(description.outcome).toBe("found");

            if (description.outcome !== "found")
            {
                throw new Error("The file was expected to be found.");
            }

            // "é" is two bytes in UTF-8, so the size is five, not four.
            expect(description.sizeInBytes).toBe(5);
            expect(description.modifiedAt.toEpochMilliseconds()).toBe(MODIFIED_AT.toEpochMilliseconds());
        });

        test("finds an empty file, with a size of nothing", async () =>
        {
            const description = await fileAt(folder().file("empty.txt", ""), "empty.txt").describe();

            expect(description).toMatchObject({ outcome: "found", sizeInBytes: 0 });
        });

        test.each([
            ["no file at the path", "target", (builder: PublicFolderBuilder) => builder],
            ["a path under a file, which the disk reports as no folder", "a.txt/target", (builder: PublicFolderBuilder) => builder.file("a.txt", "x")],
            ["a folder", "target", (builder: PublicFolderBuilder) => builder.folder("target")],
            ["a link to a file, which is read as the link and never followed", "target", (builder: PublicFolderBuilder) => builder.linkToFile("target", builder.outsideFile("secret.txt"))],
            ["a link to a folder", "target", (builder: PublicFolderBuilder) => builder.linkToFolder("target", builder.outsideFolder("elsewhere"))],
            ["a broken link", "target", (builder: PublicFolderBuilder) => builder.brokenLink("target")],
        ])("is missing for %s", async (_label, relativePath, arrange) =>
        {
            expect(await fileAt(arrange(folder()), relativePath).describe()).toEqual({ outcome: "missing" });
        });

        test("throws any other failure, such as a folder on the path the process may not read", async () =>
        {
            if (PublicFolderBuilder.canMakeFoldersUnreadable() === false)
            {
                return;
            }

            const builder = folder().unreadableFolder("locked");

            await expect(fileAt(builder, "locked/hidden.txt").describe()).rejects.toMatchObject({ code: "EACCES" });
        });

        test("reads nothing when it is made, so holding one says nothing about whether the file exists", () =>
        {
            expect(() => new LocalFile("/no/such/folder/anywhere.txt")).not.toThrow();
            expect(new LocalFile("/no/such/folder/anywhere.txt").path).toBe("/no/such/folder/anywhere.txt");
        });
    });

    describe("realPath()", () =>
    {
        test("gives a path with no link on it back unchanged", async () =>
        {
            const builder = folder().file("a.txt", "x");
            const realFilePath = realpathSync(builder.pathOf("a.txt"));

            expect(await new LocalFile(realFilePath).realPath()).toBe(realFilePath);
        });

        test("follows a link to the file it points to", async () =>
        {
            const builder = folder();
            const target = builder.outsideFile("secret.txt");

            builder.linkToFile("link.txt", target);

            expect(await fileAt(builder, "link.txt").realPath()).toBe(realpathSync(target));
        });

        test.each([
            ["no file", (builder: PublicFolderBuilder) => builder],
            ["a broken link", (builder: PublicFolderBuilder) => builder.brokenLink("target")],
        ])("is null for %s", async (_label, arrange) =>
        {
            expect(await fileAt(arrange(folder()), "target").realPath()).toBeNull();
        });

        test("throws any failure but no such file", async () =>
        {
            if (PublicFolderBuilder.canMakeFoldersUnreadable() === false)
            {
                return;
            }

            const builder = folder().unreadableFolder("locked");

            await expect(fileAt(builder, "locked/hidden.txt").realPath()).rejects.toMatchObject({ code: "EACCES" });
        });
    });

    describe("its media type", () =>
    {
        test.each([
            ["a.css", "text/css", true],
            ["a.js", "text/javascript", true],
            ["a.mjs", "text/javascript", true],
            ["a.html", "text/html", true],
            ["a.json", "application/json", true],
            ["a.txt", "text/plain", true],
            ["a.map", "application/json", true],
            ["a.svg", "image/svg+xml", false],
            ["a.png", "image/png", false],
            ["a.woff2", "font/woff2", false],
            ["a.webmanifest", "application/manifest+json", false],
            ["no-extension", "application/octet-stream", false],
        ])("of %s is %s, without parameters, and it is text: %s", (fileName, mediaType, isText) =>
        {
            const file = new LocalFile(`/srv/public/${fileName}`);

            expect(file.mediaType).toBe(mediaType);
            expect(file.isText).toBe(isText);
        });
    });

    describe("its content", () =>
    {
        test("is the file's bytes as a body, for a response to send", async () =>
        {
            const builder = folder().file("a.txt", "the content");

            expect(await fileAt(builder, "a.txt").body().text()).toBe("the content");
        });

        test("is the whole file as a stream, for a response that must send all of it", async () =>
        {
            const builder = folder().file("a.txt", "the whole content");

            expect(await new Response(fileAt(builder, "a.txt").stream()).text()).toBe("the whole content");
        });
    });
});

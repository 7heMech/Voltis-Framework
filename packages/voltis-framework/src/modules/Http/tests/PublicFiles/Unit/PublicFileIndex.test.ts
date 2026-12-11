import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";

import { PublicFileIndex } from "#voltis/modules/Http/PublicFiles/PublicFileIndex";
import { PublicFileNameRule } from "#voltis/modules/Http/PublicFiles/PublicFileNameRule";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { PublicFolderBuilder } from "#voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";

/**
 * Serving a public file is a security boundary: only a file the index
 * found by walking the public folder is ever served, a request's path
 * is a key looked up exactly and never a path or a pattern, and at the
 * request a file reached through a link made after the walk is refused.
 * The walk's rules are pinned by what lands in the index, never by
 * reading the scan's options, so a change of Bun's defaults or of the
 * options fails a case here.
 */

let transport: CapturingTransport;
let restoreLogger: () => void;

function indexOver(folder: string | null, refreshesOnMiss: boolean = false): PublicFileIndex
{
    const index = new PublicFileIndex({ publicFolderPath: folder, refreshesOnMiss: refreshesOnMiss });

    index.build();

    return index;
}

function urlPathsOf(index: PublicFileIndex): readonly string[]
{
    return [...index.urlPaths()].sort();
}

/** What a request for `requestPath` would be answered with: the file's outcome on disk, or no file in the index. */
async function servedAt(index: PublicFileIndex, requestPath: string): Promise<"found" | "missing" | "not in the index">
{
    const publicFile = index.find(requestPath);

    if (publicFile === null)
    {
        return "not in the index";
    }

    return (await index.describe(publicFile)).outcome;
}

async function warningMessages(): Promise<readonly string[]>
{
    return (await warningsCapturedBy(transport)).map((warning) => warning.message);
}

describe("PublicFileIndex", () =>
{
    beforeEach(() =>
    {
        ({ transport, restore: restoreLogger } = installCapturingLogger());
    });

    afterEach(() =>
    {
        restoreLogger();
        PublicFolderBuilder.removeAll();
    });

    describe("the walk", () =>
    {
        test("holds the folder's files and nothing the rules leave out: no dotfile, no dot folder, no link of any kind, no folder", async () =>
        {
            const builder = PublicFolderBuilder.create()
                .file("a.txt", "a")
                .file("img/logo.png", "png")
                .file(".env", "SECRET=1")
                .file(".hidden/x.txt", "x")
                .file("img/.cache/x.png", "x")
                .folder("empty-folder");

            builder
                .linkToFile("link-out.txt", builder.outsideFile("secret.txt"))
                .linkToFolder("linkdir", builder.outsideFolder("elsewhere"))
                .linkToFile("link-in.css", builder.pathOf("a.txt"))
                .brokenLink("broken.txt");

            expect(urlPathsOf(indexOver(builder.publicFolder))).toEqual(["/a.txt", "/img/logo.png"]);
            expect(await warningMessages()).toEqual([]);
        });

        test("records each file by the folder's real path, so describe() can tell a link put on the path later", () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");

            expect(indexOver(builder.publicFolder).find("/a.txt")?.file.path).toBe(`${realpathSync(builder.publicFolder)}/a.txt`);
        });

        test("asks the name rule about every path the scan returns, leaving out one it refuses, and says so", async () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a").file("b.txt", "b");
            const isServable = PublicFileNameRule.isServable.bind(PublicFileNameRule);
            const ruleSpy = spyOn(PublicFileNameRule, "isServable").mockImplementation((relativePath: string) => relativePath !== "a.txt" && isServable(relativePath));

            try
            {
                expect(urlPathsOf(indexOver(builder.publicFolder))).toEqual(["/b.txt"]);
            }
            finally
            {
                ruleSpy.mockRestore();
            }

            const warnings = await warningsCapturedBy(transport);

            expect(warnings.map((warning) => warning.message)).toEqual([
                expect.stringContaining("returned paths with a name that starts with a dot") as unknown as string,
            ]);
            expect(warnings[0]?.context).toMatchObject({ pathsLeftOut: 1, firstPathsLeftOut: ["a.txt"] });
        });
    });

    describe(".well-known", () =>
    {
        test("is served directly inside the public folder, at any depth below it, apart from its dotfiles, dot folders and links", () =>
        {
            const builder = PublicFolderBuilder.create()
                .file(".well-known/security.txt", "contact")
                .file(".well-known/sub/deep.txt", "deep")
                .file(".well-known/.dot", "x")
                .file(".well-known/.inner/x.txt", "x")
                .file("sub/.well-known/x.txt", "x");

            builder.linkToFile(".well-known/link.txt", builder.outsideFile("secret.txt"));

            expect(urlPathsOf(indexOver(builder.publicFolder))).toEqual(["/.well-known/security.txt", "/.well-known/sub/deep.txt"]);
        });

        test("is not walked when it is itself a link to a folder outside", () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");

            builder.linkToFolder(".well-known", builder.outsideFolder("outside-well-known"));
            builder.outsideFile("outside-well-known/security.txt");

            expect(urlPathsOf(indexOver(builder.publicFolder))).toEqual(["/a.txt"]);
        });

        test("is not served when it is a file", () =>
        {
            const builder = PublicFolderBuilder.create().file(".well-known", "a file");

            expect(urlPathsOf(indexOver(builder.publicFolder))).toEqual([]);
        });
    });

    describe("a request's path is a key, looked up exactly", () =>
    {
        function namedFilesIndex(): PublicFileIndex
        {
            const builder = PublicFolderBuilder.create()
                .file("a.txt", "a")
                .file("img/logo.png", "png")
                .file("my file.txt", "spaced")
                .file("star*.txt", "star")
                .file("q?.txt", "q")
                .file("br[1].txt", "br")
                .file("cu{a,b}.txt", "cu");

            return indexOver(builder.publicFolder);
        }

        test.each([
            ["a plain path", "/a.txt", "/a.txt"],
            ["a nested path", "/img/logo.png", "/img/logo.png"],
            ["an encoded letter", "/%61.txt", "/a.txt"],
            ["an encoded space", "/my%20file.txt", "/my file.txt"],
            ["a name holding *", "/star*.txt", "/star*.txt"],
            ["a name holding ?, encoded", "/q%3F.txt", "/q?.txt"],
            ["a name holding brackets", "/br[1].txt", "/br[1].txt"],
            ["a name holding braces", "/cu{a,b}.txt", "/cu{a,b}.txt"],
        ])("finds %s", (_label, requestPath, urlPath) =>
        {
            expect(namedFilesIndex().find(requestPath)?.urlPath).toBe(urlPath);
        });

        test.each([
            ["a .. at the start", "/../a.txt"],
            ["a .. in the middle", "/img/../a.txt"],
            ["an encoded .. at the start", "/%2e%2e/a.txt"],
            ["an encoded .. in the middle", "/img/%2E%2E/a.txt"],
            ["a .. at the end", "/a.txt/.."],
            ["an encoded /", "/img%2flogo.png"],
            ["an encoded backslash", "/img%5clogo.png"],
            ["a raw backslash", "/img\\logo.png"],
            ["an encoded NUL", "/a.txt%00"],
            ["a raw NUL", "/a.txt\x00"],
            ["another case", "/A.TXT"],
            ["a trailing slash", "/a.txt/"],
            ["no leading slash", "a.txt"],
            ["a doubled slash", "//a.txt"],
            ["invalid percent-encoding", "/%zz.txt"],
            ["percent-encoding that is not UTF-8", "/%c3%28.txt"],
            ["a folder's own path", "/img"],
            ["a folder's own path with its slash", "/img/"],
            ["the root", "/"],
            ["a glob of every file", "/*"],
            ["a glob of every file at any depth", "/**/*"],
            ["a glob within a folder", "/img/*.png"],
            ["a single-character glob", "/a.tx?"],
            ["a glob that would match a name holding *", "/st?r*.txt"],
            ["a bracket class", "/[a].txt"],
            ["a brace set", "/{a,b}.txt"],
        ])("finds nothing for %s", (_label, requestPath) =>
        {
            expect(requestPath.includes("\x00") ? requestPath.charCodeAt(requestPath.length - 1) : 0).toBe(0);
            expect(namedFilesIndex().find(requestPath)).toBeNull();
        });

        test("an empty index answers without decoding the path", () =>
        {
            const decodeSpy = spyOn(globalThis, "decodeURIComponent");

            try
            {
                expect(PublicFileIndex.empty().find("/%61.txt")).toBeNull();
                expect(decodeSpy).not.toHaveBeenCalled();
            }
            finally
            {
                decodeSpy.mockRestore();
            }
        });
    });

    describe("describe(), at the request", () =>
    {
        test("finds a file that is where the walk recorded it", async () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");

            expect(await servedAt(indexOver(builder.publicFolder), "/a.txt")).toBe("found");
        });

        test("refuses a file replaced by a link after the walk", async () =>
        {
            const builder = PublicFolderBuilder.create().file("swap.txt", "x");
            const index = indexOver(builder.publicFolder);

            rmSync(builder.pathOf("swap.txt"));
            symlinkSync(builder.outsideFile("secret.txt"), builder.pathOf("swap.txt"));

            expect(await servedAt(index, "/swap.txt")).toBe("missing");
        });

        test("refuses a file whose folder was replaced by a link after the walk", async () =>
        {
            const builder = PublicFolderBuilder.create().file("img/logo.png", "png");
            const index = indexOver(builder.publicFolder);
            const outsideImages = builder.outsideFolder("outside-img");

            builder.outsideFile("outside-img/logo.png", "OUTSIDE");
            renameSync(builder.pathOf("img"), `${builder.applicationRoot}/img-moved`);
            symlinkSync(outsideImages, builder.pathOf("img"));

            expect(await servedAt(index, "/img/logo.png")).toBe("missing");
        });

        test("finds a file removed after the walk missing", async () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");
            const index = indexOver(builder.publicFolder);

            rmSync(builder.pathOf("a.txt"));

            expect(await servedAt(index, "/a.txt")).toBe("missing");
        });

        test("serves the files of a public folder that is itself a link, since that is where the application says they are", async () =>
        {
            const builder = PublicFolderBuilder.create().file("img/logo.png", "png");
            const linkedFolder = `${builder.applicationRoot}/public-link`;

            symlinkSync(builder.publicFolder, linkedFolder);

            const index = indexOver(linkedFolder);

            expect(urlPathsOf(index)).toEqual(["/img/logo.png"]);
            expect(await servedAt(index, "/img/logo.png")).toBe("found");
        });
    });

    describe("the folder", () =>
    {
        test("that does not exist gives an empty index", () =>
        {
            const builder = PublicFolderBuilder.create();

            expect(urlPathsOf(indexOver(`${builder.applicationRoot}/no-such-folder`))).toEqual([]);
        });

        test("that is a file gives an empty index", () =>
        {
            const builder = PublicFolderBuilder.create().file("a-file", "x");

            expect(urlPathsOf(indexOver(builder.pathOf("a-file")))).toEqual([]);
        });

        test("with an unreadable folder inside fails the build loud", () =>
        {
            if (PublicFolderBuilder.canMakeFoldersUnreadable() === false)
            {
                return;
            }

            const builder = PublicFolderBuilder.create().file("a.txt", "a").unreadableFolder("locked");

            expect(() => indexOver(builder.publicFolder)).toThrow(expect.objectContaining({ code: "EACCES" }) as unknown as Error);
        });

        test("that changes while it is walked leaves the index as it was, with a warning naming the folder", async () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");
            const index = indexOver(builder.publicFolder);

            builder.file("b.txt", "b");

            const scanSpy = spyOn(Bun.Glob.prototype, "scanSync").mockImplementation(() =>
            {
                throw Object.assign(new Error("ENOENT: a folder went away"), { code: "ENOENT" });
            });

            try
            {
                index.build();
            }
            finally
            {
                scanSpy.mockRestore();
            }

            expect(urlPathsOf(index)).toEqual(["/a.txt"]);

            const warnings = await warningsCapturedBy(transport);

            expect(warnings.map((warning) => warning.message)).toEqual([
                expect.stringContaining("changed while it was being read") as unknown as string,
            ]);
            expect(warnings[0]?.context).toMatchObject({ folder: builder.publicFolder });
        });

        test("is empty before the index is built", () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");
            const unbuilt = new PublicFileIndex({ publicFolderPath: builder.publicFolder, refreshesOnMiss: false });

            expect(unbuilt.urlPaths()).toEqual([]);
            expect(unbuilt.find("/a.txt")).toBeNull();
        });

        test("an empty() index never holds a file, built or not, and never walks again", () =>
        {
            const index = PublicFileIndex.empty();

            index.build();

            expect(index.urlPaths()).toEqual([]);
            expect(index.refreshAfterMiss()).toBe(false);
        });
    });

    describe("refreshAfterMiss()", () =>
    {
        let nowSpy: ReturnType<typeof spyOn> | null = null;
        let nowMs = 0;

        beforeEach(() =>
        {
            nowMs = 10_000;
            nowSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
        });

        afterEach(() =>
        {
            nowSpy?.mockRestore();
        });

        test("in development, walks again a second after the last walk, so a file added while the server runs is found", () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");
            const index = indexOver(builder.publicFolder, true);

            builder.file("added.txt", "new");

            nowMs += 999;
            expect(index.refreshAfterMiss()).toBe(false);
            expect(index.find("/added.txt")).toBeNull();

            nowMs += 1;
            expect(index.refreshAfterMiss()).toBe(true);
            expect(index.find("/added.txt")?.urlPath).toBe("/added.txt");
        });

        test("walks at most once a second, however many requests miss", () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");
            const index = indexOver(builder.publicFolder, true);
            const buildSpy = spyOn(index, "build");

            nowMs += 1_000;
            expect(index.refreshAfterMiss()).toBe(true);
            expect([index.refreshAfterMiss(), index.refreshAfterMiss()]).toEqual([false, false]);
            expect(buildSpy).toHaveBeenCalledTimes(1);
        });

        test("outside development, never walks again", () =>
        {
            const builder = PublicFolderBuilder.create().file("a.txt", "a");
            const index = indexOver(builder.publicFolder, false);

            builder.file("added.txt", "new");
            nowMs += 60_000;

            expect(index.refreshAfterMiss()).toBe(false);
            expect(index.find("/added.txt")).toBeNull();
        });
    });

    describe("its source", () =>
    {
        test("find() never joins the request's path to a folder, or hands it to a glob", () =>
        {
            const source = readFileSync(new URL("../../../PublicFiles/PublicFileIndex.ts", import.meta.url), "utf-8");
            const findStart = source.indexOf("public find(requestPath: string)");
            const findEnd = source.indexOf("public async describe(", findStart);
            const findBody = source.slice(findStart, findEnd);

            expect(findStart).toBeGreaterThan(-1);
            expect(findEnd).toBeGreaterThan(findStart);
            expect(findBody).not.toContain("Bun.Glob");
            expect(findBody).not.toContain("publicFolderPath");
            expect(findBody).not.toContain("join");
            expect(findBody).not.toContain("new LocalFile");
            expect(findBody).toContain("this.filesByUrlPath.get(urlPath)");
        });
    });
});

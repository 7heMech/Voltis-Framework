import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FrontEndBuildFiles } from "#voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import type { ViteManifestChunkDescription } from "#voltis/modules/Testing/Internal/View/Types/ViteManifestChunkDescription";
import { AssetManifest } from "#voltis/modules/View/Assets/AssetManifest";
import { AssetEntryNotFoundError } from "#voltis/modules/View/Errors/AssetEntryNotFoundError";
import { AssetManifestInvalidError } from "#voltis/modules/View/Errors/AssetManifestInvalidError";
import { AssetManifestMissingError } from "#voltis/modules/View/Errors/AssetManifestMissingError";

/**
 * The build's manifest is a file on disk, and its paths are written
 * into every page, so it is never trusted. Its bytes must be UTF-8, its
 * JSON is parsed with the keys that reach a prototype refused, every
 * chunk is checked to its shape, and a built file's path is kept only
 * when it stays inside the build folder. Nothing of a refused file's
 * content is put in the error's text: the parser's own message, which
 * can quote the file, travels as the cause.
 *
 * Read once in production, since a build and its manifest are deployed
 * together; read again on a change in development; and a manifest that
 * is not there is looked for again at the next call.
 */

/**
 * A manifest with every shape the walk of imports meets: an entry with
 * two imports, a chunk two imports deep, a chunk both imports share, a
 * circle back to the entry, another between two chunks, a lazily loaded
 * chunk, and a stylesheet entry. `extra` is a field the reader does not
 * read.
 */
const WALK_MANIFEST_TEXT = JSON.stringify({
    "shared/resources/main.ts": {
        file: "assets/main.js",
        isEntry: true,
        css: ["assets/main.css"],
        imports: ["_a.js", "_b.js"],
        dynamicImports: ["shared/resources/LazyPage.ts"],
        extra: "a field outside the contract",
    },
    "_a.js": { file: "assets/a.js", imports: ["_shared.js", "_deep.js"], css: ["assets/a.css"] },
    "_b.js": { file: "assets/b.js", imports: ["_shared.js", "shared/resources/main.ts"] },
    "_shared.js": { file: "assets/shared.js", css: ["assets/shared.css"], imports: ["_a.js"] },
    "_deep.js": { file: "assets/deep.js" },
    "shared/resources/LazyPage.ts": { file: "assets/lazy.js", isDynamicEntry: true, css: ["assets/lazy.css"] },
    "shared/resources/print.css": { file: "assets/print.css", isEntry: true },
});

const MAIN_ENTRY = "shared/resources/main.ts";

/** The reason an `AssetManifestInvalidError` gives, between "cannot be used: " and the advice after it. */
function reasonOf(refusal: AssetManifestInvalidError): string
{
    const reasonStart = refusal.message.indexOf("cannot be used: ") + "cannot be used: ".length;
    const reasonEnd = refusal.message.lastIndexOf(". Run `bun voltis build`");

    return refusal.message.slice(reasonStart, reasonEnd);
}

function chunkEntry(file: string, extra: Partial<ViteManifestChunkDescription> = {}): ViteManifestChunkDescription
{
    return { file: file, isEntry: true, ...extra };
}

describe("AssetManifest", () =>
{
    let applicationRoot: string;
    let files: FrontEndBuildFiles;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-asset-manifest-"));
        files = new FrontEndBuildFiles(applicationRoot);
    });

    afterEach(() =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function productionManifest(): AssetManifest
    {
        return new AssetManifest({ manifestPath: files.paths.manifestFile, readsAgainWhenChanged: false });
    }

    function developmentManifest(): AssetManifest
    {
        return new AssetManifest({ manifestPath: files.paths.manifestFile, readsAgainWhenChanged: true });
    }

    function refusalOf(content: string | Uint8Array): AssetManifestInvalidError
    {
        files.writeManifestText(content);

        return FailureCapture.thrown(() => productionManifest().load(), AssetManifestInvalidError);
    }

    describe("a manifest that cannot be used", () =>
    {
        test("bytes that are not UTF-8 are refused, with the decoder's failure as the cause", () =>
        {
            const refusal = refusalOf(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]));

            expect(reasonOf(refusal)).toBe("its bytes are not UTF-8 text");
            expect(refusal.cause).toBeInstanceOf(TypeError);
            expect(refusal.code).toBe("view-asset-manifest-invalid");
            expect(refusal.manifestPath).toBe(files.paths.manifestFile);
        });

        test("text that is not JSON is refused, with none of the text in the message and the parser's failure as the cause", () =>
        {
            const refusal = refusalOf("{ \"SECRET-CONTENT-OF-THE-FILE\": ");

            expect(reasonOf(refusal)).toBe("it is not JSON, or it holds a key that could reach an object's prototype");
            expect(refusal.message).not.toContain("SECRET-CONTENT-OF-THE-FILE");
            expect(refusal.cause).toBeInstanceOf(SyntaxError);
        });

        test.each([
            ["a __proto__ key at the top", "{\"__proto__\": {\"file\": \"a.js\"}}"],
            ["a __proto__ key inside a chunk", "{\"a\": {\"file\": \"a.js\", \"__proto__\": {\"isEntry\": true}}}"],
            ["a constructor key holding a prototype", "{\"a\": {\"file\": \"a.js\", \"constructor\": {\"prototype\": {}}}}"],
        ])("%s is refused by the prototype-safe parse, before any chunk is read", (_label, content) =>
        {
            const refusal = refusalOf(content);

            expect(reasonOf(refusal)).toBe("it is not JSON, or it holds a key that could reach an object's prototype");
            expect((refusal.cause as Error).name).toBe("DangerousJsonKeyError");
        });

        test.each([
            ["a list", "[]"],
            ["a string", "\"assets/main.js\""],
            ["a number", "5"],
            ["null", "null"],
        ])("a manifest holding %s and not an object of chunks is refused", (_label, content) =>
        {
            expect(reasonOf(refusalOf(content))).toBe("it does not hold a JSON object of chunks");
        });

        test.each([
            ["a number", "{\"a\": 5}"],
            ["a list", "{\"a\": [\"assets/a.js\"]}"],
            ["null", "{\"a\": null}"],
        ])("a chunk that is %s is refused, naming the chunk", (_label, content) =>
        {
            expect(reasonOf(refusalOf(content))).toBe("the chunk \"a\" is not a JSON object");
        });

        test.each([
            ["no file", {}],
            ["null", { file: null }],
            ["a number", { file: 5 }],
            ["an empty path", { file: "" }],
            ["an absolute path", { file: "/etc/passwd" }],
            ["a path through the folder above", { file: "assets/../../secret.js" }],
            ["the folder above, percent-encoded", { file: "assets/%2E%2e/secret.js" }],
            ["a scheme-relative URL", { file: "//attacker.example/x.js" }],
            ["a backslash", { file: "assets\\x.js" }],
            ["a query", { file: "assets/x.js?v=1" }],
            ["a fragment", { file: "assets/x.js#top" }],
            ["a C0 control character", { file: "assets/x\u0007.js" }],
            ["a C1 control character", { file: "assets/x\u009b.js" }],
        ])("a chunk whose 'file' is %s is refused, since it does not stay inside the build folder", (_label, chunkFields) =>
        {
            expect(reasonOf(refusalOf(JSON.stringify({ a: chunkFields }))))
                .toBe("the chunk \"a\" has a 'file' that is not the path of a file in the build folder");
        });

        test.each([
            ["null", { file: "a.js", css: null }],
            ["text and not a list", { file: "a.js", css: "a.css" }],
            ["a list holding a path to the folder above", { file: "a.js", css: ["assets/a.css", "../a.css"] }],
            ["a list holding a number", { file: "a.js", css: [5] }],
        ])("a chunk whose 'css' is %s is refused", (_label, chunkFields) =>
        {
            expect(reasonOf(refusalOf(JSON.stringify({ a: chunkFields }))))
                .toBe("the chunk \"a\" has a 'css' that is not a list of paths of files in the build folder");
        });

        test.each([
            ["null", { file: "a.js", imports: null }],
            ["text and not a list", { file: "a.js", imports: "b" }],
            ["a list holding a number", { file: "a.js", imports: [5] }],
            ["a list holding an empty name", { file: "a.js", imports: [""] }],
        ])("a chunk whose 'imports' is %s is refused", (_label, chunkFields) =>
        {
            expect(reasonOf(refusalOf(JSON.stringify({ a: chunkFields }))))
                .toBe("the chunk \"a\" has an 'imports' that is not a list of chunk names");
        });

        test("a chunk importing a chunk the manifest does not hold is refused, naming both", () =>
        {
            expect(reasonOf(refusalOf(JSON.stringify({ a: { file: "a.js", imports: ["_missing.js"] } }))))
                .toBe("the chunk \"a\" imports \"_missing.js\", which the manifest does not hold");
        });

        test.each([
            ["null", null],
            ["text", "yes"],
            ["a number", 1],
        ])("a chunk whose 'isEntry' is %s is refused", (_label, isEntry) =>
        {
            expect(reasonOf(refusalOf(JSON.stringify({ a: { file: "a.js", isEntry: isEntry } }))))
                .toBe("the chunk \"a\" has an 'isEntry' that is not true or false");
        });

        test("a field set on Object.prototype elsewhere in the process is never read as a chunk's own", () =>
        {
            // Fields a polluted prototype could give every chunk: an entry
            // flag, a stylesheet to load, and a built file for a chunk
            // that names none.
            const pollutedPrototype = Object.prototype as unknown as Record<string, unknown>;

            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main.js"), "_a.js": { file: "assets/a.js" } });
            pollutedPrototype["isEntry"] = true;
            pollutedPrototype["css"] = ["assets/injected.css"];
            pollutedPrototype["file"] = "assets/injected.js";

            try
            {
                const manifest = productionManifest();

                expect(manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY).entryChunk.stylesheets).toEqual([]);
                expect(FailureCapture.thrown(() => manifest.resolveEntry("_a.js", "\"_a.js\""), AssetEntryNotFoundError).message)
                    .toContain("but not as an entry");
                expect(reasonOf(refusalOf(JSON.stringify({ b: {} }))))
                    .toBe("the chunk \"b\" has a 'file' that is not the path of a file in the build folder");
            }
            finally
            {
                delete pollutedPrototype["isEntry"];
                delete pollutedPrototype["css"];
                delete pollutedPrototype["file"];
            }
        });

        test.each([
            ["is empty", ""],
            ["holds an escape sequence", "a\u001b[2Jb"],
            ["holds DEL", "a\u007fb"],
            ["holds a C1 control character", "a\u0085b"],
        ])("a chunk whose name %s is refused, and the name is not shown", (_label, chunkKey) =>
        {
            const refusal = refusalOf(JSON.stringify({ [chunkKey]: { file: "a.js" } }));

            expect(reasonOf(refusal)).toBe("one of its chunks has a name that is empty or holds a control character");
            expect(refusal.message).not.toContain(chunkKey === "" ? "\"\"" : chunkKey);
        });

        test("a chunk's name in an error is quoted and cut to 120 characters", () =>
        {
            const longKey = "k".repeat(300);

            expect(reasonOf(refusalOf(JSON.stringify({ [longKey]: 5 })))).toBe(`the chunk "${"k".repeat(120)}" is not a JSON object`);
        });

        test("a manifest that cannot be read is refused, naming the failure's code", () =>
        {
            // A folder at the manifest's path is a file that exists and
            // cannot be read, which no environment gives a test as
            // reliably as a permission does.
            mkdirSync(files.paths.manifestFile, { recursive: true });

            const refusal = FailureCapture.thrown(() => productionManifest().load(), AssetManifestInvalidError);

            expect(reasonOf(refusal)).toStartWith("the file could not be read (");
            expect(reasonOf(refusal)).toContain("EISDIR");
        });

        test("isPresent() throws for a manifest that cannot be used, as load() does", () =>
        {
            files.writeManifestText("[]");

            expect(() => productionManifest().isPresent()).toThrow(AssetManifestInvalidError);
        });
    });

    describe("an entry and what it imports", () =>
    {
        test("each imported chunk is listed once, in the order a reader meets it, the lazily loaded chunk never, and the circles end", () =>
        {
            files.writeManifestText(WALK_MANIFEST_TEXT);

            const resolved = productionManifest().resolveEntry(MAIN_ENTRY, `"${MAIN_ENTRY}"`);

            // _a, then what _a imports (_shared, which leads back to _a, and
            // _deep two imports down), then _b, whose imports are listed.
            expect(resolved.entryChunk.file).toBe("assets/main.js");
            expect(resolved.importedChunks.map((chunk) => chunk.file)).toEqual([
                "assets/a.js",
                "assets/shared.js",
                "assets/deep.js",
                "assets/b.js",
            ]);
        });

        test("a chunk is built again from the fields the reader checked, so a field outside the contract never reaches a reader", () =>
        {
            files.writeManifestText(WALK_MANIFEST_TEXT);

            const entryChunk = productionManifest().resolveEntry(MAIN_ENTRY, `"${MAIN_ENTRY}"`).entryChunk;

            expect(Object.keys(entryChunk).sort()).toEqual(["file", "imports", "isEntry", "stylesheets"]);
            expect(entryChunk).toEqual({
                file: "assets/main.js",
                isEntry: true,
                stylesheets: ["assets/main.css"],
                imports: ["_a.js", "_b.js"],
            });
        });

        test("a chunk with no 'css', 'imports' or 'isEntry' is read as having none and as not an entry", () =>
        {
            files.writeManifest({ "_deep.js": { file: "assets/deep.js" }, [MAIN_ENTRY]: chunkEntry("assets/main.js", { imports: ["_deep.js"] }) });

            const resolved = productionManifest().resolveEntry(MAIN_ENTRY, MAIN_ENTRY);

            expect(resolved.importedChunks).toEqual([{ file: "assets/deep.js", isEntry: false, stylesheets: [], imports: [] }]);
        });

        test("a name the manifest does not hold is refused, listing the entries the build does have", () =>
        {
            files.writeManifestText(WALK_MANIFEST_TEXT);

            const refusal = FailureCapture.thrown(
                () => productionManifest().resolveEntry("shared/resources/missing.ts", "\"shared/resources/missing.ts\""),
                AssetEntryNotFoundError
            );

            expect(refusal.entry).toBe("\"shared/resources/missing.ts\"");
            expect(refusal.message).toBe(
                "assets(\"shared/resources/missing.ts\") names an entry the front end does not have. The build's manifest " +
                "has no file of that name. The build's entries are \"shared/resources/main.ts\", \"shared/resources/print.css\". " +
                "An entry is named by its path from the application's root, exactly as it is written in `entries` in " +
                "vite.config.ts. After adding one there, run `bun voltis build`."
            );
        });

        test("a build with more than ten entries names the first ten and counts the rest", () =>
        {
            const entries = Object.fromEntries(
                Array.from({ length: 13 }, (_, index) => [`entry-${index}.ts`, chunkEntry(`assets/entry-${index}.js`)])
            );

            files.writeManifest(entries);

            const refusal = FailureCapture.thrown(() => productionManifest().resolveEntry("missing.ts", "\"missing.ts\""), AssetEntryNotFoundError);

            expect(refusal.message).toContain("\"entry-9.ts\", and 3 more.");
            expect(refusal.message).not.toContain("entry-10.ts");
        });

        test("a build with no entry at all says so", () =>
        {
            files.writeManifest({ "_a.js": { file: "assets/a.js" } });

            const refusal = FailureCapture.thrown(() => productionManifest().resolveEntry("missing.ts", "\"missing.ts\""), AssetEntryNotFoundError);

            expect(refusal.message).toContain("The build has no entry at all.");
        });

        test("a chunk the build holds but not as an entry is refused for that reason, not as a missing name", () =>
        {
            files.writeManifestText(WALK_MANIFEST_TEXT);

            const refusal = FailureCapture.thrown(
                () => productionManifest().resolveEntry("shared/resources/LazyPage.ts", "\"shared/resources/LazyPage.ts\""),
                AssetEntryNotFoundError
            );

            expect(refusal.message).toContain("The build has a file of that name, but not as an entry, so a page cannot load it by name.");
        });

        test.each(["__proto__", "constructor", "toString", "hasOwnProperty"])(
            "%s as an entry's name is a name the manifest does not hold, never a property of an object",
            (entryName) =>
            {
                files.writeManifestText(WALK_MANIFEST_TEXT);

                const refusal = FailureCapture.thrown(() => productionManifest().resolveEntry(entryName, `"${entryName}"`), AssetEntryNotFoundError);

                expect(refusal.message).toContain("The build's manifest has no file of that name.");
            }
        );
    });

    describe("finding the manifest, and reading it again", () =>
    {
        test("with no manifest, load() does nothing, isPresent() is false, and an entry throws naming where it was looked for", () =>
        {
            const manifest = productionManifest();

            expect(manifest.load()).toBeUndefined();
            expect(manifest.isPresent()).toBe(false);

            const refusal = FailureCapture.thrown(() => manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY), AssetManifestMissingError);

            expect(refusal.manifestPath).toBe(files.paths.manifestFile);
            expect(refusal.message).toContain(`there is no manifest at '${files.paths.manifestFile}'`);
        });

        test("a manifest that appears after a call found none is read at the next call, in production too", () =>
        {
            const manifest = productionManifest();

            expect(manifest.isPresent()).toBe(false);

            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main.js") });

            expect(manifest.isPresent()).toBe(true);
            expect(manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY).entryChunk.file).toBe("assets/main.js");
        });

        test("in production a manifest is kept once read, so a manifest changed or removed on disk is not read again", () =>
        {
            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main-first.js") });

            const manifest = productionManifest();

            manifest.load();
            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main-second.js") });
            utimesSync(files.paths.manifestFile, new Date(), new Date(Date.now() + 60_000));

            expect(manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY).entryChunk.file).toBe("assets/main-first.js");

            files.removeManifest();

            expect(manifest.isPresent()).toBe(true);
        });

        test("in development a changed manifest is read again, and a removed one is missing again", () =>
        {
            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main-first.js") });

            const manifest = developmentManifest();

            expect(manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY).entryChunk.file).toBe("assets/main-first.js");

            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main-second.js") });
            utimesSync(files.paths.manifestFile, new Date(), new Date(Date.now() + 60_000));

            expect(manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY).entryChunk.file).toBe("assets/main-second.js");

            files.removeManifest();

            expect(manifest.isPresent()).toBe(false);
            expect(() => manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY)).toThrow(AssetManifestMissingError);
        });

        test("in development a manifest whose size and modification time are unchanged is not read again", () =>
        {
            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main-aaaa.js") });

            const stampedAt = new Date(Date.now() - 60_000);

            utimesSync(files.paths.manifestFile, stampedAt, stampedAt);

            const manifest = developmentManifest();

            manifest.load();

            // The same size, and the modification time put back: the file
            // reads as unchanged, so the first reading stands.
            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main-bbbb.js") });
            utimesSync(files.paths.manifestFile, stampedAt, stampedAt);

            expect(manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY).entryChunk.file).toBe("assets/main-aaaa.js");
        });

        test("in development a manifest made unusable after a good reading is refused at the next call", () =>
        {
            files.writeManifest({ [MAIN_ENTRY]: chunkEntry("assets/main.js") });

            const manifest = developmentManifest();

            manifest.load();
            files.writeManifestText("{ not json");
            utimesSync(files.paths.manifestFile, new Date(), new Date(Date.now() + 60_000));

            expect(() => manifest.resolveEntry(MAIN_ENTRY, MAIN_ENTRY)).toThrow(AssetManifestInvalidError);
        });
    });
});

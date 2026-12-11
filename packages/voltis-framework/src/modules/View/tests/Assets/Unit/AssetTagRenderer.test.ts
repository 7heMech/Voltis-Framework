import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { FrontEndBuildFiles } from "#voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { AssetTagRenderer } from "#voltis/modules/View/Assets/AssetTagRenderer";
import { PageAssetLinks } from "#voltis/modules/View/Assets/PageAssetLinks";
import { AssetEntryNotFoundError } from "#voltis/modules/View/Errors/AssetEntryNotFoundError";
import { AssetManifestInvalidError } from "#voltis/modules/View/Errors/AssetManifestInvalidError";
import { AssetManifestMissingError } from "#voltis/modules/View/Errors/AssetManifestMissingError";

/**
 * The tags `assets()` writes. Against a build they name the built files
 * the manifest lists, stylesheets first, then the entry, then a module
 * preload for each chunk it imports; with a Vite development server
 * running, in development only, they load Vite's client and the entry's
 * source from that server. Every tag carries the render's nonce, and a
 * page with a nonce gets one `csp-nonce` meta tag for Vite's own code
 * to read it from.
 *
 * Every URL is a fixed prefix and a path checked where it was read, and
 * is escaped as it is written, so a name holding markup stays text.
 */

const MAIN_ENTRY = "shared/resources/main.ts";
const WIDGET_ENTRY = "shared/resources/widget.ts";
const PRINT_ENTRY = "shared/resources/print.css";
const ORIGIN = "http://localhost:5173";
const NONCE = "n0nce";

const BUILD_MANIFEST = {
    [MAIN_ENTRY]: { file: "assets/main.js", isEntry: true, css: ["assets/main.css"], imports: ["_a.js", "_b.js"], dynamicImports: ["_lazy.js"] },
    [WIDGET_ENTRY]: { file: "assets/widget.js", isEntry: true, imports: ["_shared.js"] },
    "_a.js": { file: "assets/a.js", imports: ["_shared.js", "_deep.js"], css: ["assets/a.css"] },
    "_b.js": { file: "assets/b.js", imports: ["_shared.js"] },
    "_shared.js": { file: "assets/shared.js", css: ["assets/shared.css"] },
    "_deep.js": { file: "assets/deep.js" },
    "_lazy.js": { file: "assets/lazy.js", isDynamicEntry: true, css: ["assets/lazy.css"] },
    [PRINT_ENTRY]: { file: "assets/print.css", isEntry: true },
};

describe("AssetTagRenderer", () =>
{
    let applicationRoot: string;
    let files: FrontEndBuildFiles;
    let transport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-asset-tags-"));
        files = new FrontEndBuildFiles(applicationRoot);
        ({ transport, restore: restoreLogger } = installCapturingLogger());
    });

    afterEach(() =>
    {
        restoreLogger();
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function renderer(isDevelopment: boolean): AssetTagRenderer
    {
        return AssetTagRenderer.forApplication({ applicationBasePath: applicationRoot, isDevelopment: isDevelopment });
    }

    /** Write an entry's source file, which the development server compiles as the browser asks for it. */
    function writeSourceFile(relativePath: string): void
    {
        const absolutePath = joinPath(applicationRoot, relativePath);

        mkdirSync(dirnamePath(absolutePath), { recursive: true });
        writeFileSync(absolutePath, "export {};\n", "utf-8");
    }

    function tagsOf(tagRenderer: AssetTagRenderer, entry: unknown, nonce: string | null, pageLinks: PageAssetLinks = new PageAssetLinks()): string
    {
        return tagRenderer.tagsFor(entry, nonce, pageLinks).html;
    }

    describe("against a build", () =>
    {
        beforeEach(() =>
        {
            files.writeManifest(BUILD_MANIFEST);
        });

        test("writes the stylesheets, then the entry, then a preload for each imported chunk, each carrying the nonce, after the nonce's meta tag", () =>
        {
            expect(tagsOf(renderer(false), MAIN_ENTRY, NONCE).split("\n")).toEqual([
                `<meta property="csp-nonce" nonce="${NONCE}">`,
                `<link rel="stylesheet" href="/build/assets/main.css" nonce="${NONCE}">`,
                `<link rel="stylesheet" href="/build/assets/a.css" nonce="${NONCE}">`,
                `<link rel="stylesheet" href="/build/assets/shared.css" nonce="${NONCE}">`,
                `<script type="module" src="/build/assets/main.js" nonce="${NONCE}"></script>`,
                `<link rel="modulepreload" href="/build/assets/a.js" nonce="${NONCE}">`,
                `<link rel="modulepreload" href="/build/assets/shared.js" nonce="${NONCE}">`,
                `<link rel="modulepreload" href="/build/assets/deep.js" nonce="${NONCE}">`,
                `<link rel="modulepreload" href="/build/assets/b.js" nonce="${NONCE}">`,
            ]);
        });

        test("with no nonce, writes no meta tag and no nonce attribute", () =>
        {
            const tags = tagsOf(renderer(false), MAIN_ENTRY, null);

            expect(tags).not.toContain("csp-nonce");
            expect(tags).not.toContain("nonce=");
            expect(tags.split("\n")[0]).toBe("<link rel=\"stylesheet\" href=\"/build/assets/main.css\">");
        });

        test("a lazily loaded chunk is never preloaded, and its stylesheet never linked", () =>
        {
            const tags = tagsOf(renderer(false), MAIN_ENTRY, null);

            expect(tags).not.toContain("lazy");
        });

        test("a stylesheet entry is loaded by a stylesheet link, not a script", () =>
        {
            expect(tagsOf(renderer(false), PRINT_ENTRY, null)).toBe("<link rel=\"stylesheet\" href=\"/build/assets/print.css\">");
        });

        test("a nonce is escaped as it is written", () =>
        {
            expect(tagsOf(renderer(false), PRINT_ENTRY, "a\"b<c&d")).toContain("nonce=\"a&quot;b&lt;c&amp;d\"");
        });

        test("a built file whose name holds markup is written as text, through the escaper", () =>
        {
            files.writeManifest({ [MAIN_ENTRY]: { file: "assets/x\"><script>alert(1)</script>.js", isEntry: true } });

            expect(tagsOf(renderer(false), MAIN_ENTRY, null))
                .toBe("<script type=\"module\" src=\"/build/assets/x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;.js\"></script>");
        });

        test("a stylesheet or an imported chunk whose name holds markup is written as text, through the escaper", () =>
        {
            files.writeManifest({
                [MAIN_ENTRY]: { file: "assets/main.js", isEntry: true, css: ["assets/s\"><b>.css"], imports: ["_c.js"] },
                "_c.js": { file: "assets/c\"><i>.js" },
            });

            const tags = tagsOf(renderer(false), MAIN_ENTRY, null).split("\n");

            expect(tags[0]).toBe("<link rel=\"stylesheet\" href=\"/build/assets/s&quot;&gt;&lt;b&gt;.css\">");
            expect(tags[2]).toBe("<link rel=\"modulepreload\" href=\"/build/assets/c&quot;&gt;&lt;i&gt;.js\">");
        });

        test("a file one call linked is not linked again by another call for the same page, and a call with nothing left writes nothing", () =>
        {
            const tagRenderer = renderer(false);
            const pageLinks = new PageAssetLinks();

            tagsOf(tagRenderer, MAIN_ENTRY, NONCE, pageLinks);

            // The widget shares _shared with the main entry: only its own
            // script is left to write, and no second meta tag.
            expect(tagsOf(tagRenderer, WIDGET_ENTRY, NONCE, pageLinks)).toBe(`<script type="module" src="/build/assets/widget.js" nonce="${NONCE}"></script>`);
            expect(tagsOf(tagRenderer, MAIN_ENTRY, NONCE, pageLinks)).toBe("");
        });

        test("another page starts with nothing linked", () =>
        {
            const tagRenderer = renderer(false);

            tagsOf(tagRenderer, PRINT_ENTRY, NONCE);

            expect(tagsOf(tagRenderer, PRINT_ENTRY, NONCE)).toContain("csp-nonce");
        });

        test("hasBuiltFrontEnd() is true once there is a manifest", () =>
        {
            expect(renderer(false).hasBuiltFrontEnd()).toBe(true);
        });
    });

    describe("with a Vite development server running", () =>
    {
        beforeEach(() =>
        {
            files.writeHotFile(ORIGIN);
            writeSourceFile(MAIN_ENTRY);
            writeSourceFile(WIDGET_ENTRY);
            writeSourceFile("shared/resources/app.css");
        });

        test("loads Vite's client and the entry's source from the server, each with the nonce, after the nonce's meta tag", () =>
        {
            expect(tagsOf(renderer(true), MAIN_ENTRY, NONCE).split("\n")).toEqual([
                `<meta property="csp-nonce" nonce="${NONCE}">`,
                `<script type="module" src="${ORIGIN}/@vite/client" nonce="${NONCE}"></script>`,
                `<script type="module" src="${ORIGIN}/${MAIN_ENTRY}" nonce="${NONCE}"></script>`,
            ]);
        });

        test("reads no manifest: the tags are written with none there", () =>
        {
            expect(() => tagsOf(renderer(true), MAIN_ENTRY, null)).not.toThrow();
        });

        test("a stylesheet entry is linked from the server", () =>
        {
            expect(tagsOf(renderer(true), "shared/resources/app.css", null).split("\n")).toEqual([
                `<script type="module" src="${ORIGIN}/@vite/client"></script>`,
                `<link rel="stylesheet" href="${ORIGIN}/shared/resources/app.css">`,
            ]);
        });

        test("Vite's client is loaded once for a page however many entries it loads", () =>
        {
            const tagRenderer = renderer(true);
            const pageLinks = new PageAssetLinks();

            tagsOf(tagRenderer, MAIN_ENTRY, null, pageLinks);

            expect(tagsOf(tagRenderer, WIDGET_ENTRY, null, pageLinks)).toBe(`<script type="module" src="${ORIGIN}/${WIDGET_ENTRY}"></script>`);
        });

        test("an entry with no file under the application's root is refused, as a misspelt entry is against a build", () =>
        {
            const refusal = FailureCapture.thrown(() => tagsOf(renderer(true), "shared/resources/mian.ts", null), AssetEntryNotFoundError);

            expect(refusal.message).toContain("There is no file at that path under the application's root.");
        });

        test("an entry whose path holds markup is written as text, through the escaper", () =>
        {
            const markupEntry = "shared/resources/a\"b<c.ts";

            writeSourceFile(markupEntry);

            expect(tagsOf(renderer(true), markupEntry, null)).toContain(`src="${ORIGIN}/shared/resources/a&quot;b&lt;c.ts"`);
        });

        test("with no hot file the tags fall back to the build", () =>
        {
            files.removeHotFile();
            files.writeManifest(BUILD_MANIFEST);

            expect(tagsOf(renderer(true), PRINT_ENTRY, null)).toBe("<link rel=\"stylesheet\" href=\"/build/assets/print.css\">");
        });
    });

    describe("development tags only in development", () =>
    {
        test("outside development a hot file on disk is never read: the tags name the build and the origin is null", () =>
        {
            files.writeHotFile(ORIGIN);
            files.writeManifest(BUILD_MANIFEST);
            writeSourceFile(MAIN_ENTRY);

            const tagRenderer = renderer(false);

            expect(tagRenderer.frontEndDevelopmentServerOrigin()).toBeNull();
            expect(tagsOf(tagRenderer, PRINT_ENTRY, null)).toBe("<link rel=\"stylesheet\" href=\"/build/assets/print.css\">");
        });

        test("outside development an invalid hot file is never opened, so nothing is logged about it", async () =>
        {
            files.writeHotFile("not an address");

            renderer(false).frontEndDevelopmentServerOrigin();

            expect(await warningsCapturedBy(transport)).toEqual([]);
        });

        test("in development the hot file's origin is read", () =>
        {
            files.writeHotFile(ORIGIN);

            expect(renderer(true).frontEndDevelopmentServerOrigin()).toBe(ORIGIN);
        });

        test("outside development a changed manifest is not read again, and in development it is", () =>
        {
            files.writeManifest({ [PRINT_ENTRY]: { file: "assets/print-1.css", isEntry: true } });

            const production = renderer(false);
            const development = renderer(true);

            production.loadManifest();
            development.loadManifest();
            files.writeManifest({ [PRINT_ENTRY]: { file: "assets/print-22.css", isEntry: true } });

            expect(tagsOf(production, PRINT_ENTRY, null)).toContain("print-1.css");
            expect(tagsOf(development, PRINT_ENTRY, null)).toContain("print-22.css");
        });
    });

    describe("an entry the front end does not have", () =>
    {
        beforeEach(() =>
        {
            files.writeManifest(BUILD_MANIFEST);
        });

        test.each([
            ["a number", 5, "a number"],
            ["null", null, "null"],
            ["undefined", undefined, "undefined"],
            ["an empty name", "", "\"\""],
            ["an absolute path", "/shared/resources/main.ts", "\"/shared/resources/main.ts\""],
            ["a path through the folder above", "../main.ts", "\"../main.ts\""],
            ["a backslash", "shared\\resources\\main.ts", "\"shared\\\\resources\\\\main.ts\""],
            ["a query", "shared/resources/main.ts?v=1", "\"shared/resources/main.ts?v=1\""],
            ["a URL", "http://attacker.example/x.ts", "\"http://attacker.example/x.ts\""],
        ])("%s is refused before the manifest is read, named safely in the message", (_label, entry, described) =>
        {
            const refusal = FailureCapture.thrown(() => tagsOf(renderer(false), entry, NONCE), AssetEntryNotFoundError);

            expect(refusal.entry).toBe(described);
            expect(refusal.message).toBe(
                `assets(${described}) names an entry the front end does not have. An entry is named by its path from the ` +
                "application's root, as text, such as \"shared/resources/main.ts\": no leading \"/\", and no \"..\"."
            );
        });

        test("a refused entry is written into the message as JSON and cut to 200 characters, so a control character is escaped", () =>
        {
            const refusal = FailureCapture.thrown(() => tagsOf(renderer(false), `/${"x".repeat(300)}\u001b[2J`, null), AssetEntryNotFoundError);

            expect(refusal.entry).toBe(JSON.stringify(`/${"x".repeat(199)}`));
            expect(refusal.message).not.toContain("\u001b");
        });

        test("an entry the manifest does not hold is refused by the manifest, naming the entries it has", () =>
        {
            const refusal = FailureCapture.thrown(() => tagsOf(renderer(false), "shared/resources/missing.ts", null), AssetEntryNotFoundError);

            expect(refusal.message).toContain("The build's manifest has no file of that name.");
        });

        test("a chunk that is not an entry is refused as one", () =>
        {
            const refusal = FailureCapture.thrown(() => tagsOf(renderer(false), "_shared.js", null), AssetEntryNotFoundError);

            expect(refusal.message).toContain("but not as an entry");
        });
    });

    describe("no front end at all", () =>
    {
        test("with no manifest and no development server, an entry throws AssetManifestMissingError, in either environment", () =>
        {
            expect(() => tagsOf(renderer(false), MAIN_ENTRY, null)).toThrow(AssetManifestMissingError);
            expect(() => tagsOf(renderer(true), MAIN_ENTRY, null)).toThrow(AssetManifestMissingError);
        });

        test("hasBuiltFrontEnd() is false, and loadManifest() does nothing", () =>
        {
            const tagRenderer = renderer(false);

            expect(tagRenderer.hasBuiltFrontEnd()).toBe(false);
            expect(() => tagRenderer.loadManifest()).not.toThrow();
        });

        test("loadManifest() throws for a manifest that cannot be used, so the caller reports it and not the first page", () =>
        {
            files.writeManifestText("{ not json");

            expect(() => renderer(false).loadManifest()).toThrow(AssetManifestInvalidError);
        });
    });

    describe("the page's links", () =>
    {
        test("claim() is true the first time a URL is claimed and false after, and the meta tag is claimed once", () =>
        {
            const pageLinks = new PageAssetLinks();

            expect([pageLinks.claim("/build/a.js"), pageLinks.claim("/build/a.js"), pageLinks.claim("/build/b.js")]).toEqual([true, false, true]);
            expect([pageLinks.claimNonceMetaTag(), pageLinks.claimNonceMetaTag()]).toEqual([true, false]);
        });

        test("the tag renderer asks the page before each file, so a file the page holds is never written twice", () =>
        {
            files.writeManifest(BUILD_MANIFEST);

            const pageLinks = new PageAssetLinks();
            const claimSpy = spyOn(pageLinks, "claim");

            tagsOf(renderer(false), MAIN_ENTRY, null, pageLinks);

            expect(claimSpy.mock.calls.map((call) => call[0])).toEqual([
                "/build/assets/main.css",
                "/build/assets/a.css",
                "/build/assets/shared.css",
                "/build/assets/main.js",
                "/build/assets/a.js",
                "/build/assets/shared.js",
                "/build/assets/deep.js",
                "/build/assets/b.js",
            ]);
        });
    });
});

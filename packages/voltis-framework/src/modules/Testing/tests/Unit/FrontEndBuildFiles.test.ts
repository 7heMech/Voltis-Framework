import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { FrontEndBuildFiles } from "@voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { AssetManifest } from "@voltis/modules/View/Assets/AssetManifest";

/**
 * The asset suites hand the manifest and hot-file readers what this
 * helper writes. A file written at a path the readers do not read would
 * make every "missing file" case pass for the wrong reason, so each case
 * reads back through the real reader or the real path.
 */
describe("FrontEndBuildFiles", () =>
{
    let applicationRoot: string;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-front-end-files-"));
    });

    afterEach(() =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    test("a manifest written from a description is the one the real reader finds, with its entry", () =>
    {
        new FrontEndBuildFiles(applicationRoot).writeManifest({
            "shared/resources/main.ts": { file: "assets/main-abc.js", isEntry: true, css: ["assets/main-abc.css"] },
        });
        const manifest = new AssetManifest({ manifestPath: joinPath(applicationRoot, "public/build/.vite/manifest.json"), readsAgainWhenChanged: false });

        expect(manifest.isPresent()).toBe(true);
        expect(manifest.resolveEntry("shared/resources/main.ts", "shared/resources/main.ts").entryChunk.file).toBe("assets/main-abc.js");
    });

    test("bytes are written exactly as given, so a reader can be handed text that is not UTF-8", () =>
    {
        const files = new FrontEndBuildFiles(applicationRoot).writeManifestText(new Uint8Array([0xff, 0xfe, 0x7b]));

        expect([...readFileSync(files.paths.manifestFile)]).toEqual([0xff, 0xfe, 0x7b]);
    });

    test("the hot file holds the default development origin, or the text given, and is removed again", () =>
    {
        const files = new FrontEndBuildFiles(applicationRoot).writeHotFile();

        expect(readFileSync(files.paths.hotFile, "utf-8")).toBe("http://localhost:5173");
        files.writeHotFile("http://127.0.0.1:5183");
        expect(readFileSync(files.paths.hotFile, "utf-8")).toBe("http://127.0.0.1:5183");
        files.removeHotFile();
        expect(existsSync(files.paths.hotFile)).toBe(false);
    });

    test("the reload marker and the manifest are written under the application root at the paths AssetPaths names", () =>
    {
        const files = new FrontEndBuildFiles(applicationRoot).writeReloadMarker("1").writeManifest({});

        expect(files.paths.reloadMarkerFile).toBe(joinPath(applicationRoot, "storage/framework/vite.reload"));
        expect(readFileSync(files.paths.reloadMarkerFile, "utf-8")).toBe("1");
        files.removeManifest();
        expect(existsSync(files.paths.manifestFile)).toBe(false);
    });
});

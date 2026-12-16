import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";
import { BrowserReloadMarker } from "#voltis/modules/View/Assets/BrowserReloadMarker";

/**
 * `dev` writes the reload marker once the server it restarted is
 * listening again, and the Vite plugin reloads the open pages each time
 * the file is written. The plugin watches the file at `AssetPaths`'
 * path, so the marker must be written exactly there, its folder made
 * when an application has none yet.
 */

describe("BrowserReloadMarker", () =>
{
    let applicationRoot: string;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-reload-marker-"));
    });

    afterEach(() =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    test("is at the path the plugin watches", () =>
    {
        expect(new BrowserReloadMarker(applicationRoot).path).toBe(new AssetPaths(applicationRoot).reloadMarkerFile);
    });

    test("writing it makes its folder and holds the restarted server's process id, for a person reading it", () =>
    {
        const marker = new BrowserReloadMarker(applicationRoot);

        marker.write(4_242);

        expect(readFileSync(marker.path, "utf-8")).toBe("4242\n");
    });

    test("writing it again replaces what it held, so each write is a new change for the watcher", () =>
    {
        const marker = new BrowserReloadMarker(applicationRoot);

        marker.write(1);
        marker.write(2);

        expect(readFileSync(marker.path, "utf-8")).toBe("2\n");
    });

    test("removing it deletes the file, and removing one that is not there does nothing", () =>
    {
        const marker = new BrowserReloadMarker(applicationRoot);

        marker.write(1);
        marker.remove();

        expect(existsSync(marker.path)).toBe(false);
        expect(() => marker.remove()).not.toThrow();
    });
});

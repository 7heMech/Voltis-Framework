import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname as dirnamePath } from "node:path";
import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";
import type { ViteManifestChunkDescription } from "#voltis/modules/Testing/Internal/View/Types/ViteManifestChunkDescription";

/**
 * Writes the files a front-end build and a running Vite development
 * server leave for the server to read, at the paths `AssetPaths` names
 * under an application root a test made: the build's manifest, the hot
 * file and the reload marker. Each is written from a description, or as
 * the exact bytes a case gives, so a reader can be handed a valid file
 * or a hostile one.
 *
 * It writes and removes files only; the test owns the root, and removes
 * it after each case.
 */
export class FrontEndBuildFiles
{
    public static readonly displayName: string = "FrontEndBuildFiles";

    public readonly paths: AssetPaths;

    public constructor(applicationRoot: string)
    {
        this.paths = new AssetPaths(applicationRoot);
    }

    /** Writes the manifest Vite writes for a build, from each chunk's description, keyed by the chunk's name. */
    public writeManifest(chunksByKey: Readonly<Record<string, ViteManifestChunkDescription>>): this
    {
        return this.writeManifestText(JSON.stringify(chunksByKey));
    }

    /** Writes `content` as the manifest's text, in UTF-8, or its bytes exactly as given. */
    public writeManifestText(content: string | Uint8Array): this
    {
        FrontEndBuildFiles.writeFile(this.paths.manifestFile, content);

        return this;
    }

    public removeManifest(): this
    {
        rmSync(this.paths.manifestFile, { force: true });

        return this;
    }

    /** Writes the hot file a running development server leaves: its origin, or the exact text or bytes given. */
    public writeHotFile(content: string | Uint8Array = "http://localhost:5173"): this
    {
        FrontEndBuildFiles.writeFile(this.paths.hotFile, content);

        return this;
    }

    public removeHotFile(): this
    {
        rmSync(this.paths.hotFile, { force: true });

        return this;
    }

    /** Writes the marker `voltis dev` writes once a restarted server is listening. */
    public writeReloadMarker(content: string = String(Date.now())): this
    {
        FrontEndBuildFiles.writeFile(this.paths.reloadMarkerFile, content);

        return this;
    }

    private static writeFile(filePath: string, content: string | Uint8Array): void
    {
        mkdirSync(dirnamePath(filePath), { recursive: true });

        if (typeof content === "string")
        {
            writeFileSync(filePath, content, "utf-8");

            return;
        }

        writeFileSync(filePath, content);
    }
}

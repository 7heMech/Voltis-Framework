import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname as dirnamePath } from "node:path";

import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";

/**
 * The file through which the `dev` command tells the Vite plugin to
 * reload the pages open in a browser. The command writes it once the
 * server it restarted is listening again, and the plugin, which
 * watches the file's folder, reloads the pages each time the file is
 * written.
 *
 * Only the writing matters. The plugin never reads the file, so what it
 * holds is for a person looking at it: the process id of the server
 * that had just started.
 */
export class BrowserReloadMarker
{
    public static readonly displayName: string = "BrowserReloadMarker";

    private readonly markerPath: string;

    public constructor(applicationBasePath: string)
    {
        this.markerPath = new AssetPaths(applicationBasePath).reloadMarkerFile;
    }

    public get path(): string
    {
        return this.markerPath;
    }

    /** Write the marker, creating its folder, which reloads the open pages. */
    public write(restartedServerPid: number): void
    {
        mkdirSync(dirnamePath(this.markerPath), { recursive: true });
        writeFileSync(this.markerPath, `${restartedServerPid}\n`, "utf-8");
    }

    /** Remove the marker. Removing one that is not there does nothing. */
    public remove(): void
    {
        rmSync(this.markerPath, { force: true });
    }
}

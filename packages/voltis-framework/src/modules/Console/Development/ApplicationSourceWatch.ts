import { statSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { join as joinPath } from "node:path";

import type { SourceWatchOptions } from "@voltis/modules/Console/Development/Types/SourceWatchOptions";
import { WatchedSourcePaths } from "@voltis/modules/Console/Development/WatchedSourcePaths";

/**
 * One running watch on an application's source: a watcher on the
 * application's root, for the files kept there, and one on each watched
 * folder, for everything under it.
 *
 * - **The root is watched as a folder, never file by file.** An editor
 *   that saves by writing a new file over the old one leaves a watcher
 *   on the old file hearing nothing, and a file made after the watch
 *   began, as `.env` often is, would have no watcher at all.
 * - **A watched folder that is created, removed or replaced is watched
 *   afresh.** On Linux a watcher on a folder that was removed hears
 *   nothing more, even once a folder of the same name is back. The root
 *   watcher reports the folder's own name when that happens, which is
 *   when its watcher is opened again.
 * - **An open watch keeps the process running.** Waiting for the next
 *   change is what the `dev` command does, even when neither the server
 *   nor Vite is running, as after a server that failed to boot in an
 *   application with no front end. `close()` closes every watcher, so a
 *   closed watch holds nothing.
 */
export class ApplicationSourceWatch
{
    public static readonly displayName: string = "ApplicationSourceWatch";

    private readonly folderWatchers: Map<string, FSWatcher> = new Map<string, FSWatcher>();
    private rootWatcher: FSWatcher | null = null;
    private isClosed: boolean = false;

    public constructor(private readonly options: SourceWatchOptions) {}

    public start(): void
    {
        this.rootWatcher = this.openWatcher(
            this.options.applicationRoot,
            WatchedSourcePaths.ROOT_FOLDER,
            false,
            (fileName) => this.hearRootChange(fileName)
        );

        for (const folder of WatchedSourcePaths.FOLDERS)
        {
            this.watchFolder(folder);
        }
    }

    public close(): void
    {
        this.isClosed = true;
        this.rootWatcher?.close();
        this.rootWatcher = null;

        for (const folderWatcher of this.folderWatchers.values())
        {
            folderWatcher.close();
        }

        this.folderWatchers.clear();
    }

    /**
     * A change the root watcher cannot name is dropped: with no name it
     * is neither one of the root's files nor a watched folder.
     */
    private hearRootChange(fileName: string | null): void
    {
        if (fileName === null)
        {
            return;
        }

        if (WatchedSourcePaths.isWatchedFolder(fileName))
        {
            this.watchFolder(fileName);
        }

        this.options.onChange(fileName);
    }

    /**
     * Opens the folder's watcher, closing the one it had. A folder that
     * is not there is left unwatched until the root watcher reports its
     * name.
     */
    private watchFolder(folder: string): void
    {
        this.folderWatchers.get(folder)?.close();
        this.folderWatchers.delete(folder);

        const folderPath = joinPath(this.options.applicationRoot, folder);

        if (statSync(folderPath, { throwIfNoEntry: false })?.isDirectory() !== true)
        {
            return;
        }

        // A change the watcher cannot name is reported as the folder's
        // own, so it is never lost.
        const folderWatcher = this.openWatcher(
            folderPath,
            folder,
            true,
            (fileName) => this.options.onChange(fileName === null ? folder : `${folder}/${fileName}`)
        );

        if (folderWatcher !== null)
        {
            this.folderWatchers.set(folder, folderWatcher);
        }
    }

    private openWatcher(
        folderPath: string,
        label: string,
        includesSubfolders: boolean,
        hearChange: (fileName: string | null) => void
    ): FSWatcher | null
    {
        let watcher: FSWatcher;

        try
        {
            watcher = watch(folderPath, { recursive: includesSubfolders, persistent: true }, (_eventType, fileName) =>
            {
                if (this.isClosed === false)
                {
                    hearChange(fileName ?? null);
                }
            });
        }
        catch (watchError)
        {
            this.options.onFailure(label, watchError);

            return null;
        }

        watcher.on("error", (watchError) => this.options.onFailure(label, watchError));

        return watcher;
    }
}

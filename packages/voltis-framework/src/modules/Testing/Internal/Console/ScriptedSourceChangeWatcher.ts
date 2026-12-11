import { SourceChangeWatcher } from "#voltis/modules/Console/Development/SourceChangeWatcher";
import type { SourceWatch } from "#voltis/modules/Console/Development/Types/SourceWatch";
import type { SourceWatchOptions } from "#voltis/modules/Console/Development/Types/SourceWatchOptions";

/**
 * A `SourceChangeWatcher` that watches nothing on disk: the test reports
 * each change, or a failure of the watch, itself, and can see whether
 * the watch was opened and how many times it was closed. `voltis dev`'s
 * supervisor takes it where it takes a watcher.
 */
export class ScriptedSourceChangeWatcher extends SourceChangeWatcher
{
    public static override readonly displayName: string = "ScriptedSourceChangeWatcher";

    /** How many times the watch the supervisor opened has been closed. */
    public closeCount: number = 0;

    private openedWith: SourceWatchOptions | null = null;

    /** Whether a watch has been opened. */
    public get isWatching(): boolean
    {
        return this.openedWith !== null;
    }

    /** The application root the watch was opened over, or `null` before it was opened. */
    public get watchedRoot(): string | null
    {
        return this.openedWith === null ? null : this.openedWith.applicationRoot;
    }

    public override watch(options: SourceWatchOptions): SourceWatch
    {
        this.openedWith = options;

        return {
            close: () =>
            {
                this.closeCount += 1;
            },
        };
    }

    /** Reports a change to `relativePath`, a path from the application's root, as the real watch does. */
    public reportChange(relativePath: string): void
    {
        this.requireOpenWatch().onChange(relativePath);
    }

    /** Reports that the watch on `watchedFolder` failed with `failure`. */
    public reportFailure(watchedFolder: string, failure: unknown): void
    {
        this.requireOpenWatch().onFailure(watchedFolder, failure);
    }

    private requireOpenWatch(): SourceWatchOptions
    {
        if (this.openedWith === null)
        {
            throw new Error("ScriptedSourceChangeWatcher has no open watch to report to: the supervisor has not opened one.");
        }

        return this.openedWith;
    }
}

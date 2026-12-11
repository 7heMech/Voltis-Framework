import { ApplicationSourceWatch } from "#voltis/modules/Console/Development/ApplicationSourceWatch";
import type { SourceWatch } from "#voltis/modules/Console/Development/Types/SourceWatch";
import type { SourceWatchOptions } from "#voltis/modules/Console/Development/Types/SourceWatchOptions";

/**
 * Thin injectable seam over the file system's change notifications for
 * the `dev` command. Tests fake this class and report changes by hand;
 * the real one starts an {@link ApplicationSourceWatch}.
 */
export class SourceChangeWatcher
{
    public static readonly displayName: string = "SourceChangeWatcher";

    public watch(options: SourceWatchOptions): SourceWatch
    {
        const sourceWatch = new ApplicationSourceWatch(options);

        sourceWatch.start();

        return sourceWatch;
    }
}

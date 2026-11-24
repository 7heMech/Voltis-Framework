import { join as joinPath } from "node:path";

import { PidFile } from "@voltis/modules/Server/Instance/PidFile";

/**
 * The lock a running `dev` command holds: a plain-integer pid file at
 * `storage/framework/dev.pid`, written as the command starts and
 * removed as it ends, so a second `dev` from the same directory is
 * refused before it starts anything.
 *
 * A `dev` that was killed leaves the file behind, so a pid read from
 * here is always checked against the process itself before it means
 * anything.
 */
export class DevelopmentPidFile extends PidFile
{
    public static override readonly displayName: string = "DevelopmentPidFile";

    public constructor(basePath: string)
    {
        super(joinPath(basePath, "storage", "framework", "dev.pid"));
    }
}

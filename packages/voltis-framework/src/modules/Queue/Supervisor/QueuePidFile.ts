import { join as joinPath } from "node:path";

import { PidFile } from "@voltis/modules/Server/Instance/PidFile";

/**
 * The queue supervisor's instance lock: its pid, at
 * `storage/framework/queue.pid`, written when the supervisor starts and
 * removed when it has stopped its workers. A supervisor that was killed or
 * crashed leaves it behind, which is how `queue:status` tells an unclean
 * exit from a clean one.
 */
export class QueuePidFile extends PidFile
{
    public static override readonly displayName: string = "QueuePidFile";

    public constructor(basePath: string)
    {
        super(joinPath(basePath, "storage", "framework", "queue.pid"));
    }
}

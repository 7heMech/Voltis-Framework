import { join as joinPath } from "node:path";

import { CaptureLog } from "#voltis/modules/Console/ServerControl/CaptureLog";

/**
 * The queue supervisor's raw stdio, and its workers', which inherit it:
 * `storage/logs/queue-console.log`. The supervisor runs without booting
 * the app, so it has no file transports, and its own log lines (workers
 * starting, recycling, crashing and being restarted) land here. Each
 * worker's structured logs go to the app's configured log files; what it
 * writes here is only what cannot go through its logger, such as a fatal
 * error during boot.
 */
export class QueueCaptureLog extends CaptureLog
{
    public static override readonly displayName: string = "QueueCaptureLog";

    public constructor(basePath: string)
    {
        super(joinPath(basePath, "storage", "logs", "queue-console.log"));
    }
}

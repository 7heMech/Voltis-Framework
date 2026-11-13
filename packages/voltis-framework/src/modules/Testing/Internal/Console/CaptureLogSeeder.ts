import { mkdirSync, writeFileSync } from "node:fs";
import { dirname as dirnamePath } from "node:path";

import type { CaptureLog } from "@voltis/modules/Console/ServerControl/CaptureLog";

/**
 * Writes the text an earlier run left in a capture log before a case
 * launches anything, so the case can show that what a launch reports
 * comes from its own attempt only, read from the size the log had before
 * it, never from an earlier run's output. Works for every capture log,
 * the server's and the queue's alike.
 */
export class CaptureLogSeeder
{
    public static readonly displayName: string = "CaptureLogSeeder";

    /**
     * Makes the capture log's directory and writes `text` as the whole
     * log, in UTF-8, replacing what it held.
     */
    public static seed(captureLog: CaptureLog, text: string): void
    {
        mkdirSync(dirnamePath(captureLog.path), { recursive: true });
        writeFileSync(captureLog.path, text, "utf-8");
    }
}

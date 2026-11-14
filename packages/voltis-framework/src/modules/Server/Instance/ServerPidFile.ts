import { join as joinPath } from "node:path";

import { PidFile } from "@voltis/modules/Server/Instance/PidFile";

/**
 * The server's instance lock: a plain-integer pid file at
 * `storage/framework/server.pid`, written after a successful bind and
 * removed when the HTTP server stops, at the end of the shutdown's
 * drain step. Plain text by design — Unix tooling expects
 * `kill $(cat server.pid)` to work.
 *
 * A force exit, a SIGKILL or a crash before the drain completes leaves
 * the file behind; readers therefore
 * never trust it alone — a pid from here is always cross-checked
 * against process liveness before it means anything.
 */
export class ServerPidFile extends PidFile
{
    public static override readonly displayName: string = "ServerPidFile";

    public constructor(basePath: string)
    {
        super(joinPath(basePath, "storage", "framework", "server.pid"));
    }
}

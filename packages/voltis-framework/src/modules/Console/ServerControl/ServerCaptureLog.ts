import { join as joinPath } from "node:path";

import { CaptureLog } from "#voltis/modules/Console/ServerControl/CaptureLog";

/**
 * The detached server's raw stdio destination:
 * `storage/logs/server-console.log`. Structured logs flow to the file
 * transports — this file exists for the output that CANNOT go through
 * the logger: pre-config boot fatals (config and env errors crash
 * before file logging exists), the post-logger-close shutdown lines,
 * and stray direct writes. Healthy runs leave it near-empty.
 * Append-only — rotation is deliberately out of scope for now.
 */
export class ServerCaptureLog extends CaptureLog
{
    public static override readonly displayName: string = "ServerCaptureLog";

    public constructor(basePath: string)
    {
        super(joinPath(basePath, "storage", "logs", "server-console.log"));
    }
}

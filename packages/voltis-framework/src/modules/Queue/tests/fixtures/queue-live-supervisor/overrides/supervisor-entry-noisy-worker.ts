// Composed over `queue-live-app` as `supervisor-entry-noisy-worker.ts`.
import { writeSync } from "node:fs";

import { Application } from "#voltis/modules/System/Application";

// An entry whose queue workers fail before they are ready, each first
// writing terminal control characters to its stderr, which under the
// supervisor is the queue's capture log: a window-title sequence, a
// clear-screen sequence, a carriage return, colour codes and a one-byte
// C1 control. Every other command, the supervisor `queue:start --entry`
// starts from here included, runs as the fixture's `main.ts` runs it.
if (process.argv[2] === "queue:work")
{
    writeSync(2, "SupervisorNoisyWorker \x1b]0;spoofed title\x07\x1b[2J\rfailed: \x1b[31mred\x1b[0m\u009b\n");
    process.exit(1);
}

process.exit(await new Application({ basePath: import.meta.dir }).runFromCommandLine());

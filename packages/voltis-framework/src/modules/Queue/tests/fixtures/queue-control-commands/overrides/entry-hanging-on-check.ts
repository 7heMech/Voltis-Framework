// Composed over `queue-live-app` as `entry-hanging-on-check.ts`.
// An entry whose `queue:work --check` never finishes, for a restart whose
// check runs past its time limit: run with --check, it writes its pid to
// storage/hanging-check.pid, so a case can tell whether the check process
// was ended, says so on its output, which the queue's capture log
// receives, and then keeps running until it is killed. Run with anything
// else, it is the fixture's own entry.
import { mkdirSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { Application } from "#voltis/modules/System/Application";

if (process.argv.includes("--check"))
{
    mkdirSync(joinPath(import.meta.dir, "storage"), { recursive: true });
    writeFileSync(joinPath(import.meta.dir, "storage", "hanging-check.pid"), `${process.pid}\n`, "utf-8");
    process.stdout.write("This check never finishes: it runs until it is killed.\n");

    // An hourly timer keeps the process running: nothing else is left to do.
    setInterval(function()
    {
        process.stdout.write("This check is still running.\n");
    }, 3_600_000);
}
else
{
    process.exit(await new Application({ basePath: import.meta.dir }).runFromCommandLine());
}

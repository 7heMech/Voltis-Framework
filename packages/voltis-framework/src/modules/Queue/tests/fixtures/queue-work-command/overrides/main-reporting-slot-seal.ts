// Composed over `queue-live-app` as `main.ts`.
// The base entry, which then prints, on the main thread only, whether the
// global slots' write surface is still sealed once the command and the
// shutdown after it have finished. A case reads that line to see the
// shutdown reopen the slots a worker sealed. The lease thread runs this
// file too, and prints nothing.
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { Application } from "@voltis/modules/System/Application";

const exitCode = await new Application({ basePath: import.meta.dir }).runFromCommandLine();

if (Bun.isMainThread)
{
    console.log(JSON.stringify({ slotsAfterShutdown: { sealed: GlobalServiceSlot.areBindsSealed() } }));
}

process.exit(exitCode);

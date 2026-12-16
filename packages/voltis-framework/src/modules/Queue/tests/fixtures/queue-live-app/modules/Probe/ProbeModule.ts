import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { ProbeNotes } from "./Application/Services/ProbeNotes";

export class ProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: every job resolves from the dependency map.
    }

    /**
     * Blocks the main thread for ever once a `BlocksAtExitJob` has asked it
     * to, standing in for a job's leftover code that blocks the thread as
     * the worker shuts down.
     */
    public override shutdown(): void
    {
        const noteFile = ProbeNotes.blockAtShutdownFile();

        if (noteFile === null)
        {
            return;
        }

        ProbeNotes.write(noteFile, { blockingAtShutdown: true });
        ProbeNotes.spinForever();
    }
}

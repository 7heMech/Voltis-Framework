import { Listener } from "#voltis/modules/Application/Listener";
import type { ReportsPurgedEvent } from "../Events/ReportsPurgedEvent";

// The one scanned queued listener in the tree. A test declares a class of
// the same name outside the tree, which the container never scans.
export class NotifyAuditors extends Listener
{
    public static override readonly queued: boolean = true;

    public async handle(_event: ReportsPurgedEvent): Promise<void>
    {
        // Never run: the cases stop before a delivery is queued.
    }
}

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";

// The one scanned event in the tree. A test declares a class of the same
// name outside the tree, which the container never scans.
export class ReportsPurgedEvent extends ApplicationEvent
{
    public constructor(public readonly purgedCount: number)
    {
        super();
    }
}

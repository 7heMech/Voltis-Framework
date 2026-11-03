// Composed over `app` as `modules/Zeta/Application/Events/BootProbeEvent.ts`.
import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";

export class BootProbeEvent extends ApplicationEvent
{
    public constructor(public readonly dispatchedBy: string)
    {
        super();
    }
}

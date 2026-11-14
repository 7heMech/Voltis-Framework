// Composed over `minimal-app` as `modules/Errands/Application/Events/ErrandFiledEvent.ts`.
import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";

// An errand was filed. A queued listener hears it, so it carries plain
// data only.
export class ErrandFiledEvent extends ApplicationEvent
{
    public constructor(public readonly key: string)
    {
        super();
    }
}

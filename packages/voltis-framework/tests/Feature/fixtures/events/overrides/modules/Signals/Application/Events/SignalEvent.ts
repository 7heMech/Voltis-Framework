// Composed over `minimal-app` as `modules/Signals/Application/Events/SignalEvent.ts`.
import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";

// The base of the module's signals. A listener of this class hears every
// class that extends it, after the listeners of the event's own class.
export abstract class SignalEvent extends ApplicationEvent
{
    public constructor(public readonly signalName: string)
    {
        super();
    }
}

// Composed over `minimal-app` as `modules/Signals/Application/Events/NoticeEvent.ts`.
import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";

// An announcement made where no request scope may be running: a command
// outside any scope, or a module shutting down. Its one listener logs it,
// and needs nothing a scope holds.
export class NoticeEvent extends ApplicationEvent
{
    public constructor(public readonly noticeName: string)
    {
        super();
    }
}

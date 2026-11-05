// Composed over `minimal-app` as `modules/Audit/Application/Listeners/HearSignal.ts`.
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { SignalRaisedEvent } from "../../../Signals/Application/Events/SignalRaisedEvent";
import { SignalTrail } from "../../../Signals/Application/Services/SignalTrail";

// Another module's reaction to the Signals module's application event: its
// listener runs before that module's, since modules run their events()
// hooks in the order of their file paths.
export class HearSignal extends Listener
{
    public constructor(private readonly trail: SignalTrail)
    {
        super();
    }

    public handle(event: SignalRaisedEvent): void
    {
        this.trail.add(`audit: ${event.signalName}`);
    }
}

// Composed over `minimal-app` as `modules/Signals/Application/Listeners/NoteSignal.ts`.
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { SignalRaisedEvent } from "../Events/SignalRaisedEvent";
import { SignalTrail } from "../Services/SignalTrail";

// The first of the module's two listener classes, registered as an array.
// A signal named `explosive` makes it fail, so a suite can follow what a
// listener's failure does.
export class NoteSignal extends Listener
{
    public constructor(private readonly trail: SignalTrail)
    {
        super();
    }

    public handle(event: SignalRaisedEvent): void
    {
        if (event.signalName === "explosive")
        {
            throw new Error("The note listener failed.");
        }

        this.trail.add(`note: ${event.signalName}`);
    }
}

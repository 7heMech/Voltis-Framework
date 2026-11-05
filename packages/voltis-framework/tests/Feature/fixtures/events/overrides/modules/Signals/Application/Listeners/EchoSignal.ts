// Composed over `minimal-app` as `modules/Signals/Application/Listeners/EchoSignal.ts`.
import { log } from "@voltis/modules/Logging/main";
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { SignalRaisedEvent } from "../Events/SignalRaisedEvent";
import { SignalTrail } from "../Services/SignalTrail";

// The second of the module's two listener classes, after NoteSignal. It
// logs what it hears as well, so a suite can see from the log that a
// failure before it stopped it from running.
export class EchoSignal extends Listener
{
    public constructor(private readonly trail: SignalTrail)
    {
        super();
    }

    public handle(event: SignalRaisedEvent): void
    {
        this.trail.add(`echo: ${event.signalName}`);
        log().channel("Witness").info("The echo listener heard a signal.", { signal: event.signalName });
    }
}

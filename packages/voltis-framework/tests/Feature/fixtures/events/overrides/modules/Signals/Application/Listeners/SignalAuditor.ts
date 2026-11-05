// Composed over `minimal-app` as `modules/Signals/Application/Listeners/SignalAuditor.ts`.
import type { SubscriptionRegistrar } from "@voltis/modules/Events/main";
import { Subscriber } from "../../../../shared/Application/Listeners/Subscriber";
import { SignalRaisedEvent } from "../Events/SignalRaisedEvent";
import { SignalTrail } from "../Services/SignalTrail";

// A subscriber: its static subscribe() declares what it handles, and the
// instance a dispatch resolves handles it.
export class SignalAuditor extends Subscriber
{
    public constructor(private readonly trail: SignalTrail)
    {
        super();
    }

    public static subscribe(events: SubscriptionRegistrar<SignalAuditor>): void
    {
        events.on(SignalRaisedEvent, (auditor, event) => auditor.hearRaised(event));
    }

    public hearRaised(event: SignalRaisedEvent): void
    {
        this.trail.add(`auditor: ${event.signalName}`);
    }
}

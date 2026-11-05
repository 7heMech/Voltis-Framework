// Composed over `minimal-app` as `modules/Signals/Application/Events/SignalRaisedEvent.ts`.
import { SignalEvent } from "./SignalEvent";

// A signal was raised. Another module may listen to it, as `Audit` does.
export class SignalRaisedEvent extends SignalEvent
{
}

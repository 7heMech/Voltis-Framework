import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";

// The base of the module's account events, which a listener can be
// registered for to hear every one of them.
export abstract class AccountEvent extends ApplicationEvent
{
}

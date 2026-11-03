import { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * The base of an application event: something that happened in the
 * application, announced by the code that made it happen with
 * `this.dispatch()`, or built from a domain event by its own static
 * `from()` when its module publishes that domain event. Other modules
 * listen to a module's application events, never to its domain
 * events. Userland extends it through the app's
 * `shared/Application/Events/ApplicationEvent` base, and names each
 * event with an `Event` suffix: `UserRegisteredEvent`.
 */
export abstract class ApplicationEvent extends DispatchableEvent
{
    public static override readonly displayName: string = "ApplicationEvent";
}

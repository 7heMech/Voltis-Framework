import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { FrameworkEventDelivery } from "@voltis/modules/Events/Types/FrameworkEventDelivery";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { hasGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * How a framework module dispatches its own events. A module takes one
 * from `EventDispatcher.connectFrameworkEvents()` in its `register()`,
 * the only time one is handed out: the boot closes that seam before any
 * application code loads. It is not on the container and not exported
 * from `voltis/events`, so application code has no way to reach one.
 *
 * `dispatch()` never throws. A framework event reports work that already
 * stands, such as a saved session, so nothing a listener does may undo
 * or fail it. A listener's failure is logged on the `Events` channel,
 * and so is a delivery the dispatcher refused: one made before every
 * module's `events()` hook has run, after shutdown closed the
 * dispatcher, or from work whose request scope has ended. As with any
 * event, the first listener to fail stops the listeners after it.
 */
export class FrameworkEventDispatcher
{
    public static readonly displayName: string = "FrameworkEventDispatcher";

    public constructor(private readonly delivery: FrameworkEventDelivery) {}

    /**
     * A dispatcher for an application booted without the Events module.
     * No listener can have been registered there, so it delivers to none.
     */
    public static withoutDispatcher(): FrameworkEventDispatcher
    {
        return new FrameworkEventDispatcher({
            deliver: async (): Promise<void> =>
            {
                // No Events module, so no listener exists to deliver to.
            },
            nameOf: (event: FrameworkEvent): string => readConstructorName(event.constructor),
        });
    }

    /** Delivers `event` to its listeners now, resolving once every one has run or one has failed. */
    public async dispatch(event: FrameworkEvent): Promise<void>
    {
        try
        {
            await this.delivery.deliver(event);
        }
        catch (deliveryFailure)
        {
            this.reportFailedDelivery(event, deliveryFailure);
        }
    }

    /** With no logger bound, as in a unit test, nothing is logged. */
    private reportFailedDelivery(event: FrameworkEvent, deliveryFailure: unknown): void
    {
        if (hasGlobalLogger() === false)
        {
            return;
        }

        log().channel("Events").error(
            "A framework event's delivery failed. What the event reports already stands and is not affected. " +
            "The listeners registered after the one that failed did not run for this event.",
            {
                event: this.delivery.nameOf(event),
                error: ThrownValueDescriber.messageOf(deliveryFailure),
                stack: ThrownValueDescriber.stackOf(deliveryFailure),
            }
        );
    }
}

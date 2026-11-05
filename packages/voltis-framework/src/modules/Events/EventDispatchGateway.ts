import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { getGlobalEventDispatcher, hasGlobalEventDispatcher } from "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";

/**
 * The seam a base class's `dispatch()` goes through. Not a facade: no
 * binding, no helper, no container registration. It reaches the
 * dispatcher through the Events module's slot because a base class has
 * no wiring path: the container reads only a class's own constructor,
 * so a base's dependencies would never reach its subclasses.
 *
 * Base classes in other modules import it, so its runtime imports stop
 * at the slot accessor: the dispatcher itself is named as a type only.
 *
 * With no dispatcher bound, no application has booted, so no listener
 * can exist: the event is delivered to nobody. That keeps a handler's
 * unit test free of any events wiring, as `commit()` outside a request
 * scope does nothing. The `Events` facade, by contrast, fails loud when
 * nothing is bound.
 */
export class EventDispatchGateway
{
    public static readonly displayName: string = "EventDispatchGateway";

    public static async dispatch(event: DispatchableEvent): Promise<void>
    {
        if (hasGlobalEventDispatcher() === false)
        {
            return;
        }

        await getGlobalEventDispatcher().dispatch(event);
    }
}

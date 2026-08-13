import { GlobalServiceSlot } from 'voltis/container';
import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';
import { GetEventsQuery } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsQuery';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';

/**
 * Worked example of a userland facade — the `create:facade` output after
 * following its two next steps: the TODO service alias replaced with the
 * real `GetEventsHandler` import, and the instance bound eagerly in
 * `CalendarModule.boot()`.
 *
 * The facade fronts the SAME class `CalendarController` constructor-injects,
 * showing the two sanctioned access patterns side by side on one service.
 * The boot-bound instance is the de-facto singleton behind the facade — a
 * separate instance from the controller's transient injection, which is
 * harmless here precisely because the handler is stateless. A stateful
 * service would want `container.singleton(...)` so every access path shares
 * one instance.
 *
 * Facades front process-wide singletons only — never request-scoped
 * services; per-request state belongs on the Context. See
 * docs/core-concepts/facades-and-helpers.md.
 */
export abstract class Calendar
{
    public static readonly displayName: string = 'Calendar';

    // forFacade derives the slot key (app.facades.calendar.calendar), the
    // service label (Calendar.*), and the standard bind-it-in-boot message
    // from these two names — no raw wiring strings in userland code.
    private static readonly slot = GlobalServiceSlot.forFacade<GetEventsHandler>({
        facadeName: 'Calendar',
        module: 'calendar',
    });

    /**
     * Replace the bound service — once from CalendarModule.boot(), and
     * from tests to inject a stub.
     */
    public static bind(service: GetEventsHandler): void
    {
        Calendar.slot.bind(service);
    }

    /** The currently bound service — the escape hatch typed statics delegate through. */
    public static current(): GetEventsHandler
    {
        return Calendar.slot.get();
    }

    /** Clear the bound service — test teardown's counterpart to bind(). */
    public static reset(): void
    {
        Calendar.slot.reset();
    }

    /** Hand-typed static delegating per call — never caches the handler. */
    public static async events(): Promise<CalendarEventDTO[]>
    {
        return Calendar.current().handle(new GetEventsQuery());
    }

    /**
     * Hand-typed statics can also translate arguments — the facade
     * absorbs the query-object construction so call sites never build
     * a GetEventsQuery themselves.
     */
    public static async eventsBetween(fromDate: Date, toDate: Date): Promise<CalendarEventDTO[]>
    {
        return Calendar.current().handle(new GetEventsQuery(fromDate, toDate));
    }
}

/**
 * Helper twin of the Calendar facade — returns the bound service for
 * direct call-through (`calendar().handle(...)`).
 */
export function calendar(): GetEventsHandler
{
    return Calendar.current();
}

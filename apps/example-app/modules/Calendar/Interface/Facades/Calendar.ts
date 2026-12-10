import { GlobalServiceSlot, Lifetime } from 'voltis/container';
import type { Instant } from 'voltis/datetime';
import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';
import { GetEventsQuery } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsQuery';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';

/**
 * Worked example of a userland facade — the `create:facade` output after
 * following its two next steps: the TODO service alias replaced with the
 * real `GetEventsHandler` import, and the instance bound eagerly in
 * `CalendarModule.boot()`.
 *
 * The facade fronts the SAME `GetEventsHandler` instance that
 * `CalendarController` constructor-injects — `CalendarModule.register()`
 * registers the handler with `container.singleton(...)` precisely so every
 * access path shares one instance. That registration is the singleton rule
 * in action, and the reason it matters is the resolved GRAPH, not just the
 * handler's own fields: an unregistered concrete resolves transient, so
 * without the registration the facade's boot-bound instance would hold its
 * own read model while every request built a fresh one — `/calendar` and
 * `/calendar-facade-demo` would read through different objects.
 *
 * A GlobalServiceSlot facade fronts a process-wide singleton — never a
 * request-scoped service. For per-request state, use the request-scoped
 * family instead (`create:facade --request-scoped`): the `Visit` facade
 * beside this one is the worked example. See
 * docs/core-concepts/facades-and-helpers.md.
 */
export abstract class Calendar
{
    public static readonly displayName: string = 'Calendar';

    // The declared lifetime — fed into forFacade below, which validates it
    // against the slot primitive so the two can never drift apart. The bare
    // declaration is deliberate: only the INFERRED literal type satisfies
    // forFacade's option, so annotating it `: Lifetime` (or casting) would
    // disarm the drift guard.
    public static readonly lifetime = Lifetime.SINGLETON;

    // forFacade derives the slot key (app.facades.calendar.calendar), the
    // service label (Calendar.*), and the standard bind-it-in-boot message
    // from these two names — no raw wiring strings in userland code. The
    // module is written exactly as its directory is named (PascalCase);
    // kebab-casing into the key is forFacade's job.
    private static readonly slot = GlobalServiceSlot.forFacade<GetEventsHandler>({
        facadeName: 'Calendar',
        module: 'Calendar',
        lifetime: Calendar.lifetime,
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
    public static async eventsBetween(fromDate: Instant, toDate: Instant): Promise<CalendarEventDTO[]>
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

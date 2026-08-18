import { Lifetime, RequestScopedServiceSlot } from 'voltis/container';
import type { ServiceContainer, ServiceToken } from 'voltis/container';
import { CalendarVisit } from '@modules/Calendar/Application/Services/CalendarVisit';

/**
 * Worked example of a request-scoped facade — the output of
 * `create:facade Visit --module Calendar --request-scoped --helper` after
 * following its three next steps: the TODO service alias replaced with the
 * real `CalendarVisit` import, the service registered request-scoped in
 * `CalendarModule.register()`, and the recipe bound in
 * `CalendarModule.boot()` with `Visit.bind(CalendarVisit, container)`.
 *
 * Unlike the singleton `Calendar` facade beside it, this slot binds a
 * *recipe* (token + container), never an instance: every read resolves
 * through the active request scope, so within one request each call
 * returns the same `CalendarVisit`, concurrent requests never observe
 * each other's, and a read outside any scope — or after the request has
 * settled (streamed responses settle when the stream ends, so producers
 * keep a live scope) — fails loud rather than leaking across
 * invocations. The
 * `lifetime` marker and the slot primitive are validated against each
 * other at class-definition time. See
 * docs/core-concepts/facades-and-helpers.md.
 */
export abstract class Visit
{
    public static readonly displayName: string = 'Visit';

    // The declared lifetime — fed into forFacade below, which validates it
    // against the slot primitive so the two can never drift apart. The bare
    // declaration is deliberate: only the INFERRED literal type satisfies
    // forFacade's option, so annotating it `: Lifetime` (or casting) would
    // disarm the drift guard.
    public static readonly lifetime = Lifetime.REQUEST_SCOPED;

    private static readonly slot = RequestScopedServiceSlot.forFacade<CalendarVisit>({
        facadeName: 'Visit',
        module: 'Calendar',
        lifetime: Visit.lifetime,
    });

    /**
     * Install the recipe — which token to resolve and which container
     * to resolve it through — once from CalendarModule.boot().
     */
    public static bind(serviceToken: ServiceToken<CalendarVisit>, container: ServiceContainer): void
    {
        Visit.slot.bind(serviceToken, container);
    }

    /** The current request's instance — the escape hatch typed statics delegate through. */
    public static async current(): Promise<CalendarVisit>
    {
        return Visit.slot.get();
    }

    /** Clear the bound recipe — test teardown's counterpart to bind(). */
    public static reset(): void
    {
        Visit.slot.reset();
    }

    /** The current request's visit token — a curated static over the per-request instance. */
    public static async token(): Promise<string>
    {
        return (await Visit.current()).token();
    }
}

/**
 * Helper twin of the Visit facade — returns the current request's
 * instance for direct call-through.
 */
export async function visit(): Promise<CalendarVisit>
{
    return Visit.current();
}

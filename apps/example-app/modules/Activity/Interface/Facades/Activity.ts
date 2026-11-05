import { GlobalServiceSlot, Lifetime } from 'voltis/container';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';
import type { ActivityEntryDTO } from '@modules/Activity/Application/DTOs/ActivityEntryDTO';

/**
 * A facade over the module's `ActivityLog`, for code with no constructor
 * to inject it through — the closure `ActivityModule` registers in its
 * `events()` hook. It fronts the same instance the listeners and the
 * controller are injected with: `ActivityModule.register()` registers the
 * log as a singleton, and `boot()` binds it here.
 */
export abstract class Activity
{
    public static readonly displayName: string = 'Activity';

    public static readonly lifetime = Lifetime.SINGLETON;

    private static readonly slot = GlobalServiceSlot.forFacade<ActivityLog>({
        facadeName: 'Activity',
        module: 'Activity',
        lifetime: Activity.lifetime,
    });

    /** Replace the bound log — once from ActivityModule.boot(), and from tests to inject a stub. */
    public static bind(service: ActivityLog): void
    {
        Activity.slot.bind(service);
    }

    /** The currently bound log. */
    public static current(): ActivityLog
    {
        return Activity.slot.get();
    }

    /** Clear the bound log — test teardown's counterpart to bind(). */
    public static reset(): void
    {
        Activity.slot.reset();
    }

    public static record(entry: ActivityEntryDTO): void
    {
        Activity.current().record(entry);
    }

    public static entries(): readonly ActivityEntryDTO[]
    {
        return Activity.current().entries();
    }
}

/** Helper twin of the Activity facade — returns the bound log. */
export function activity(): ActivityLog
{
    return Activity.current();
}

import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { ScheduleDefinitionError } from "#voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { Schedule } from "#voltis/modules/Queue/Scheduling/Schedule";
import type { ScheduleRegistrationRoutines } from "#voltis/modules/Queue/Scheduling/Types/ScheduleRegistrationRoutines";

/**
 * The handle `QueueManager.openScheduleRegistration()` returns, once per
 * boot: it builds a schedule for each module's `schedule()` hook, lists
 * the job classes the container will resolve for them, and closes
 * registration once every module has declared its entries. After
 * `close()`, the schedule is fixed for the life of the application.
 *
 * Not exported from the module's barrel: it is the boot's.
 */
export class ScheduleRegistrationWindow
{
    public static readonly displayName: string = "ScheduleRegistrationWindow";

    public constructor(private readonly routines: ScheduleRegistrationRoutines) {}

    /**
     * The window for an application booted without the Queue module:
     * every schedule it builds refuses every entry, so a module that
     * declares one fails the boot rather than having it silently ignored.
     */
    public static withoutQueue(): ScheduleRegistrationWindow
    {
        return new ScheduleRegistrationWindow({
            scheduleFor: (moduleLabel) => new Schedule(() =>
            {
                throw new ScheduleDefinitionError(
                    "no-queue",
                    moduleLabel,
                    "this application booted without the Queue framework module, so nothing would run what it schedules."
                );
            }),
            validatedJobClasses: () => [],
            close: () =>
            {
                // Nothing was registered, so there is nothing to fix.
            },
        });
    }

    /** The schedule for one module; `moduleLabel` names the module in its refusals. */
    public scheduleFor(moduleLabel: string): Schedule
    {
        return this.routines.scheduleFor(moduleLabel);
    }

    /**
     * Every job class the application's entries name, once each: the extra
     * roots boot-time graph validation walks.
     */
    public validatedJobClasses(): readonly ServiceConstructor[]
    {
        return this.routines.validatedJobClasses();
    }

    /** Ends registration: what runs, and when, is fixed from here on. */
    public close(): void
    {
        this.routines.close();
    }
}

import { Duration } from 'voltis/datetime';
import { Backoff } from 'voltis/job';
import { log } from 'voltis/logging';

import { Job } from '@shared/Application/Jobs/Job';
import type { CalendarEventReadModelInterface } from '@modules/Calendar/Application/Contracts/CalendarEventReadModelInterface';
import type { CalendarSyncServiceInterface } from '@modules/Calendar/Application/Contracts/CalendarSyncServiceInterface';
import { CalendarSyncedEvent } from '@modules/Calendar/Application/Events/CalendarSyncedEvent';

// Syncs one provider's calendar in the background. SyncCalendarCommand and
// POST /api/calendar/sync/:provider queue it, and CalendarModule.schedule()
// runs it on a timetable. Its data is the provider's name, in this.payload;
// its services come from the container, the sync service through the
// constructor and the read model through handle(). The container builds a
// fresh instance for each attempt.
export class SyncCalendarJob extends Job<{ provider: string }>
{
    public static override readonly displayName: string = 'SyncCalendarJob';

    // A queue of its own, so a worker can be kept for calendar work alone
    // (queue:work --queue=calendar). A plain queue:work runs every queue.
    public static override readonly queue: string = 'calendar';

    // A provider that is down for a while gets five attempts, the wait
    // between them doubling from 30 seconds, never more than 15 minutes.
    public static override readonly maxAttempts: number = 5;
    public static override readonly backoff: Backoff = Backoff.exponential({
        from: Duration.ofSeconds(30),
        upTo: Duration.ofMinutes(15),
    });

    // The attempt's signal aborts at two minutes, and the adapter stops.
    public static override readonly timeout: Duration = Duration.ofMinutes(2);

    public constructor(private readonly calendarSync: CalendarSyncServiceInterface)
    {
        super();
    }

    public async handle(readModel: CalendarEventReadModelInterface): Promise<void>
    {
        const provider = this.payload.provider;
        const syncedEventCount = await this.calendarSync.sync(provider, this.context.signal);
        const calendarEvents = await readModel.events(undefined, undefined);

        // Other modules hear about the sync through this application event.
        await this.dispatch(new CalendarSyncedEvent(provider, syncedEventCount, calendarEvents.length));
    }

    // Runs once, when the job has failed on its last attempt: an error a
    // handler retries is not final until the attempts are used. A dropped
    // job, such as one naming a provider the app does not support, never
    // gets here.
    public override async failed(error: unknown): Promise<void>
    {
        log().error(
            `Syncing the '${this.payload.provider}' calendar failed on its last attempt, and will not be retried.`,
            {
                provider: this.payload.provider,
                jobId: this.context.jobId,
                attempt: this.context.attempt,
                error: error instanceof Error ? error.message : String(error),
            }
        );
    }
}

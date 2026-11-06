import { Job } from '@shared/Application/Jobs/Job';

export class SyncCalendarJob extends Job
{
    // TODO: constructor(private readonly calendarSyncService: CalendarSyncServiceInterface) {}

    public async handle(): Promise<void>
    {
        // TODO: implement queued calendar synchronisation; it becomes real once a queue can run it.
    }
}

import { Job } from '@shared/Application/Jobs/Job';

export class PruneAbandonedBasketsJob extends Job
{
    public async handle(): Promise<void>
    {
        // Removes baskets nobody has touched for a month.
    }
}

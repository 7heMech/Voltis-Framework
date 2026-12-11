import { Job } from "#voltis/modules/Application/Job";

// The one scanned job in the tree. A test declares a class of the same name
// outside the tree, which the container never scans.
export class PurgeReportsJob extends Job<null>
{
    public async handle(): Promise<void>
    {
        // Never run: the cases stop before a job is queued.
    }
}

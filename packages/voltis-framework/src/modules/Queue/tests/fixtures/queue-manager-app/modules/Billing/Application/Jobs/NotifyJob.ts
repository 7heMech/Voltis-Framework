import { Job } from "#voltis/modules/Application/Job";

// Shares its name with the Accounts module's NotifyJob, so a worker
// could not tell the two apart by name.
export class NotifyJob extends Job
{
    public async handle(): Promise<void>
    {
        // Never run: the queue refuses the class before it is queued.
    }
}

import { Job } from "#voltis/modules/Application/Job";

// Deliberately left unexported: this is the mistake the fixture exists to
// show. A class with no static export path is not registered by a
// production build, so a worker could not load it again, and the queue
// refuses to queue it. The function below is only how a test reaches a
// class it cannot import, never a pattern for an app: a real app declares
// `export class ArchiveInvoicesJob extends Job` and needs nothing else.
class ArchiveInvoicesJob extends Job
{
    public async handle(): Promise<void>
    {
        // Never run: the queue refuses the class before it is queued.
    }
}

export function archiveInvoicesJobClass(): typeof ArchiveInvoicesJob
{
    return ArchiveInvoicesJob;
}

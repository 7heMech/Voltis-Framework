// Composed over `app` as `modules/Reports/Application/Jobs/CompileReportJob.ts`.
import { Job } from "#voltis/modules/Application/Job";
import type { ReportArchiveInterface } from "../Contracts/ReportArchiveInterface";

/** A job whose dependency no module binds. */
export class CompileReportJob extends Job
{
    public constructor(private readonly archive: ReportArchiveInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.archive.store("quarterly");
    }
}

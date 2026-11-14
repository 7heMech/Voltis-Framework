// Composed over `app` as `modules/Reports/Application/Contracts/ReportArchiveInterface.ts`.
export interface ReportArchiveInterface
{
    store(report: string): Promise<void>;
}

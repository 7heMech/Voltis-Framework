// Declared without an export: the function below hands the class out, but
// that is no static export path, so a production build would not register
// the class.
class ArchiveReportJob
{
    public describe(): string
    {
        return "archive-report";
    }
}

export function archiveReportJobClass(): typeof ArchiveReportJob
{
    return ArchiveReportJob;
}

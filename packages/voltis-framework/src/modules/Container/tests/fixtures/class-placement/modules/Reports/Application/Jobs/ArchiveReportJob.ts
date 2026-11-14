// Deliberately left unexported: this is the shape the fixture exists to
// show. A class with no static export path is not registered by a
// production build, so the container answers `unexported` for it. The
// function below is only how a test reaches a class it cannot import,
// never a pattern for an app: a real app declares `export class` and
// needs nothing else.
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

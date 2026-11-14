// A type-only export carries no value, so it gives the class no export
// path either: the class is reached only through the function below.
class DigestReportJob
{
    public describe(): string
    {
        return "digest-report";
    }
}

export type { DigestReportJob };

export function digestReportJobClass(): typeof DigestReportJob
{
    return DigestReportJob;
}

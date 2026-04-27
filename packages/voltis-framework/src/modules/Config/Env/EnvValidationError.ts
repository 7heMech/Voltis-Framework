export type EnvValidationIssue = {
    readonly variableName: string;
    readonly message: string;
};

export class EnvValidationError extends Error
{
    public readonly issues: readonly EnvValidationIssue[];

    public constructor(issues: readonly EnvValidationIssue[])
    {
        super(EnvValidationError.formatReport(issues));
        this.name = "EnvValidationError";
        this.issues = issues;
    }

    private static formatReport(issues: readonly EnvValidationIssue[]): string
    {
        const issueCount = issues.length;
        const headerLine = `Environment variable validation failed (${issueCount} issue${issueCount === 1 ? "" : "s"}):`;
        const issueLines = issues
            .map(function formatIssueLine(issue): string
            {
                return `  - ${issue.variableName}: ${issue.message}`;
            })
            .join("\n");

        return `${headerLine}\n${issueLines}`;
    }
}

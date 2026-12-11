/**
 * A package could not be packed into a file, or a packed file could
 * not be unpacked. The message carries what the command printed.
 */
export class PackageArchiveError extends Error
{
    public static readonly displayName: string = "PackageArchiveError";

    public constructor(failedStep: string, exitCode: number | null, printedOutput: string)
    {
        super(`${failedStep} failed with exit code ${exitCode}.\n${printedOutput}`.trimEnd());
        this.name = "PackageArchiveError";
    }
}

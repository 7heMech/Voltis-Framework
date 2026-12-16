/**
 * The files git tracks in a package's folder could not be listed: git
 * is not installed, or the folder is not inside a git checkout. A
 * release is built from a checkout of the repository, so the build
 * stops rather than publish files it could not check. The message
 * carries what git printed.
 */
export class TrackedFileListError extends Error
{
    public static readonly displayName: string = "TrackedFileListError";

    public constructor(packageRootPath: string, printedOutput: string, options?: { cause?: unknown })
    {
        super(
            `The files git tracks in '${packageRootPath}' could not be listed. ` +
            `A package is built from a checkout of the repository, with git installed.\n${printedOutput}`.trimEnd(),
            options as ErrorOptions | undefined
        );
        this.name = "TrackedFileListError";
    }
}

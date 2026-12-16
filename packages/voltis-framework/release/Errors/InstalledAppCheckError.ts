/**
 * A step of the installed-app check found the app, or a file it was
 * made from, other than it should be. The message says what was found.
 */
export class InstalledAppCheckError extends Error
{
    public static readonly displayName: string = "InstalledAppCheckError";

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "InstalledAppCheckError";
    }
}

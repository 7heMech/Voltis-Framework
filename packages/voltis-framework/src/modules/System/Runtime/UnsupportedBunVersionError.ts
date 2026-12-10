/**
 * Thrown by `Application.boot()` when the running Bun is older than the
 * first version the framework supports. The framework relies on fixes
 * that version has, so an older Bun is refused before any config or
 * module loads.
 *
 * It is a mechanism failure, not a business rule, so it extends `Error`
 * directly.
 */
export class UnsupportedBunVersionError extends Error
{
    public static readonly displayName: string = "UnsupportedBunVersionError";

    public readonly code = "unsupported-bun-version" as const;
    public readonly runningVersion: string;
    public readonly supportedRange: string;

    public constructor(runningVersion: string, supportedRange: string, options?: { cause?: unknown })
    {
        super(
            `Bun ${runningVersion} is too old for this version of Voltis, which supports Bun ${supportedRange}. ` +
            "Upgrade Bun to a version in that range and start the application again.",
            options as ErrorOptions | undefined
        );
        this.name = "UnsupportedBunVersionError";
        this.runningVersion = runningVersion;
        this.supportedRange = supportedRange;
    }
}

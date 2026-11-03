import type { UnplaceableRootClassReason } from "@voltis/modules/Container/Types/UnplaceableRootClassReason";

/**
 * Thrown at boot when a class the container resolves at runtime,
 * though no binding names it — an event listener or subscriber — has
 * to have its dependencies checked, and graph validation cannot place
 * it among the classes the container knows. Left unchecked, a wiring
 * error below it would surface only at its first resolution, and a
 * production build might not know the class at all.
 */
export class UnplaceableRootClassError extends Error
{
    public static readonly displayName: string = "UnplaceableRootClassError";

    public readonly className: string;

    public readonly reason: UnplaceableRootClassReason;

    public constructor(className: string, reason: UnplaceableRootClassReason)
    {
        super(UnplaceableRootClassError.composeMessage(className, reason));
        this.name = "UnplaceableRootClassError";
        this.className = className;
        this.reason = reason;
    }

    private static composeMessage(className: string, reason: UnplaceableRootClassReason): string
    {
        const detail = reason === "not-found"
            ? "the container knows no class it could be among those scanned from modules/ and shared/ (in a " +
                "production build, among those the build registered)"
            : "its file does not export it, so a production build would not register it";

        return (
            `'${className}' is resolved by the container at runtime, as an event listener or subscriber is, so ` +
            `the boot checks its dependencies, but ${detail}. Declare it as \`export class ${className}\` in a ` +
            "file under modules/ or shared/."
        );
    }
}

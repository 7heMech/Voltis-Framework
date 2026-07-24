/**
 * Thrown when a service is resolved from a {@link ServiceContainer} after
 * `dispose()` has released its instances during graceful shutdown. A
 * disposed container keeps its registrations (recipes) but has dropped
 * every held instance — resolving would silently rebuild services the
 * shutdown sequence already tore down, so it fails loud instead.
 */
export class ContainerDisposedError extends Error
{
    public static readonly displayName: string = "ContainerDisposedError";

    public constructor(attemptedAction: string)
    {
        super(
            `Cannot ${attemptedAction} on a disposed service container — ` +
            `the application has shut down and its service instances have been released.`
        );
        this.name = "ContainerDisposedError";
    }
}

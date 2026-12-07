// Composed over `minimal-app` as `modules/Accounts/Application/Services/HandlerRuns.ts`.

/**
 * The paths of the requests whose route handler ran, in the order they
 * ran, so a suite can ask over a socket whether a refused request ever
 * reached its handler. Each composed app loads its own copy of this
 * class, so the list starts empty for every case.
 */
export class HandlerRuns
{
    public static readonly displayName: string = "HandlerRuns";

    private static readonly ranForPaths: string[] = [];

    public static note(path: string): void
    {
        HandlerRuns.ranForPaths.push(path);
    }

    public static list(): readonly string[]
    {
        return [...HandlerRuns.ranForPaths];
    }
}

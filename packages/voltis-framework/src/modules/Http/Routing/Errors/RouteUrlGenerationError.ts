/**
 * Module-level base for every error raised while turning a route name (or
 * controller action) plus parameters back into a URL — the reverse-routing
 * direction.
 *
 * These are library / mechanism failures: an unknown route name, a missing or
 * constraint-violating parameter, a duplicate name detected at compile. They
 * are programmer errors surfaced loud (thrown, not returned as `Result`), not
 * business or application-coordination concerns — so the base extends `Error`
 * directly rather than `DomainException` / `AppException`. See the three-way
 * taxonomy in `voltis-result-usage.md` Hard rule 1.
 *
 * Userland catches the whole family with `{ exceptions: [RouteUrlGenerationError],
 * handler: ... }` — prototype-chain dispatch matches every subclass. The class
 * is `abstract` with an `abstract readonly code` so every subclass commits to a
 * stable machine-readable identifier.
 */
export abstract class RouteUrlGenerationError extends Error
{
    public static readonly displayName: string = "RouteUrlGenerationError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "RouteUrlGenerationError";
    }
}

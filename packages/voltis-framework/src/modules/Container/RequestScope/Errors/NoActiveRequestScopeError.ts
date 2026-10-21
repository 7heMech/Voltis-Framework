/**
 * Thrown when request-scoped state is read outside an active request
 * scope — no kernel opened a frame around the calling code, so there is
 * no per-invocation store to resolve through. Failing loud here is the
 * contract: silently falling back would hand different callers secretly
 * different lifetimes, the exact bug class the request-scope layer
 * exists to prevent.
 */
export class NoActiveRequestScopeError extends Error
{
    public static readonly displayName: string = "NoActiveRequestScopeError";

    public readonly accessDescription: string;

    public constructor(options: { readonly accessDescription: string })
    {
        super(
            `${options.accessDescription} was called outside an active request scope. ` +
            "Request-scoped services are only reachable while a request or console command is being " +
            "handled — the kernel opens the scope and ends it when the request settles. Run out-of-band " +
            "work — a script, a scheduled task, a warm-up — through container.runInScope(...), which opens " +
            "a scope of its own and ends it when the work settles."
        );
        this.name = "NoActiveRequestScopeError";
        this.accessDescription = options.accessDescription;
    }
}

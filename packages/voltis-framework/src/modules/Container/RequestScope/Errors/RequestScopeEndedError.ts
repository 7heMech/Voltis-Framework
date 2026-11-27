/** What came too late: a read of a request-scoped service, or a call that belongs to a request. */
type RequestScopeAccess = "read" | "call";

/**
 * Thrown when request-scoped state is read, or work that belongs to a
 * request is asked for, inside a frame whose store has already been
 * disposed — the scope existed, but its invocation is over. Distinct
 * from {@link NoActiveRequestScopeError} (no frame at all) so the two
 * failure modes surface with their own explanations.
 *
 * `access` says which was refused, so the message reads as what the
 * code did: `"read"`, the default, for a request-scoped service read,
 * and `"call"` for a call refused because it came too late, such as a
 * mail's send or a job's push. `serviceLabel` names it either way.
 */
export class RequestScopeEndedError extends Error
{
    public static readonly displayName: string = "RequestScopeEndedError";

    private static readonly SCOPE_LIFETIME: string =
        "the request settled and its per-request store was disposed. The scope lives until the request " +
        "settles: when the handler returns for buffered responses, when the stream closes, errors, or " +
        "the client disconnects for streamed ones (a streaming producer keeps a live scope for the " +
        "stream's whole life), when the invocation completes for console commands, and when the attempt " +
        "ends for a job.";

    private static readonly OUTLIVING_WORK: string =
        "came from work that outlived the request — a detached timer, a fire-and-forget task, or code " +
        "running after the stream ended.";

    private static readonly ADVICE: string =
        "Resolve services while the request is live and close over them, or capture the values you need up front.";

    public readonly serviceLabel: string;

    public constructor(options: { readonly serviceLabel: string; readonly access?: RequestScopeAccess })
    {
        super(RequestScopeEndedError.messageFor(options.serviceLabel, options.access ?? "read"));
        this.name = "RequestScopeEndedError";
        this.serviceLabel = options.serviceLabel;
    }

    private static messageFor(serviceLabel: string, access: RequestScopeAccess): string
    {
        return `${RequestScopeEndedError.openingFor(serviceLabel, access)} — ${RequestScopeEndedError.SCOPE_LIFETIME} ` +
            `This ${access} ${RequestScopeEndedError.OUTLIVING_WORK} ${RequestScopeEndedError.ADVICE}`;
    }

    /** The sentence's start, which says what came too late: a read, or a call that was refused. */
    private static openingFor(serviceLabel: string, access: RequestScopeAccess): string
    {
        if (access === "call")
        {
            return `${serviceLabel} was refused: its request scope had already ended`;
        }

        return `${serviceLabel} was read after its request scope ended`;
    }
}

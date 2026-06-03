import { Instant } from "@voltis/modules/DateTime/Instant";
import { EntityTag } from "@voltis/modules/Http/Headers/EntityTag";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";

/**
 * Evaluates HTTP conditional-request preconditions for cache validation
 * (RFC 9110 §13), deciding whether a response whose validators are supplied is
 * "not modified" relative to what the client already holds — i.e. whether the
 * server may answer `304 Not Modified` instead of the full representation.
 *
 * Deliberately decoupled from {@link HttpResponse}: it takes the request plus
 * the response's raw validator header values, so it holds no dependency back on
 * the response object (which would form an import cycle, since `HttpResponse`
 * depends on this evaluator) and is trivially unit-testable in isolation.
 *
 * Only the two cache-validation conditionals that yield a 304 are evaluated —
 * `If-None-Match` and `If-Modified-Since`.
 */
export class ConditionalRequestEvaluator
{
    private readonly request: HttpRequest;

    public constructor(request: HttpRequest)
    {
        this.request = request;
    }

    /**
     * Decide whether the response is unchanged for this request.
     *
     *  - Only GET and HEAD are cache-validated; any other method is never a 304.
     *  - When `If-None-Match` is present it is authoritative — `If-Modified-Since`
     *    is ignored entirely (RFC 9110 §13.1.3 / §13.2.2 ordering).
     *  - `If-None-Match` uses weak comparison (§13.1.2); `*` matches any
     *    currently-held representation.
     *  - A missing or malformed `If-Modified-Since`, or a missing / unparseable
     *    `Last-Modified`, is treated as "no match" (not a 304).
     */
    public isNotModified(currentEtag: string | null, currentLastModified: string | null): boolean
    {
        if (this.request.isGet() === false && this.request.isHead() === false)
        {
            return false;
        }

        const ifNoneMatch = this.request.header("If-None-Match");

        if (ifNoneMatch !== null)
        {
            return this.matchesIfNoneMatch(ifNoneMatch, currentEtag);
        }

        return this.matchesIfModifiedSince(currentLastModified);
    }

    private matchesIfNoneMatch(ifNoneMatch: string, currentEtag: string | null): boolean
    {
        if (currentEtag === null)
        {
            return false;
        }

        const responseTag = EntityTag.parse(currentEtag);

        if (responseTag === null)
        {
            return false;
        }

        // `If-None-Match: *` matches whenever the server currently holds a
        // representation — which, since we have an ETag, it does.
        if (ifNoneMatch.trim() === "*")
        {
            return true;
        }

        return EntityTag.parseList(ifNoneMatch).some((tag) => tag.weakMatches(responseTag));
    }

    private matchesIfModifiedSince(currentLastModified: string | null): boolean
    {
        if (currentLastModified === null)
        {
            return false;
        }

        const ifModifiedSince = this.request.tryDateHeader("If-Modified-Since");

        // A malformed date is ignored, not an error (RFC 9110 §13.1.3): the
        // recipient acts as if the conditional were not present.
        if (ifModifiedSince.isError())
        {
            return false;
        }

        const clientDate = ifModifiedSince.value;

        if (clientDate === null)
        {
            return false;
        }

        const lastModified = Instant.tryFromHttpDate(currentLastModified);

        if (lastModified.isError())
        {
            return false;
        }

        // Not modified when the representation was last modified at or before
        // the copy the client already holds.
        return lastModified.value.isAfter(clientDate) === false;
    }
}

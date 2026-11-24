import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { RequestAbortClassifier } from "@voltis/modules/Http/ExceptionHandling/RequestAbortClassifier";
import type { RequestEnding } from "@voltis/modules/Http/Session/Types/RequestEnding";
import type { ResponseFinalisedListener } from "@voltis/modules/Http/Types/ResponseFinalisedListener";
import { config } from "@voltis/modules/Config/Helpers/config";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { RequestLogExclusions } from "@voltis/modules/Logging/Middleware/RequestLogExclusions";

/**
 * Logs every HTTP request as a single record on the `HTTP` channel.
 *
 * Behaviour
 * - Writes the record once the kernel has finalised the response, through
 *   `context.onResponseFinalised()`, so it names the status the client is
 *   sent. A handler that throws unwinds through this middleware before its
 *   exception is turned into a response; the record is written after, with
 *   that response's status, like any other request's. The exception itself
 *   is reported by the exception handler, never here.
 * - Picks log level by status: <400 → INFO, 4xx → WARN, 5xx → ERROR.
 * - Writes a request whose client disconnected before a response could be
 *   sent as its own INFO record, with no status: nothing was sent.
 * - Names the request's id (`request.id`) on the record as `requestId`,
 *   so the record can be matched to the response's `X-Request-Id` header
 *   and to every other record logged for the request. The id is the
 *   server's, made for every request whether or not this middleware
 *   runs; with `http.requestId.enabled` off the record carries none.
 * - Records timing via `performance.now()` for sub-millisecond accuracy,
 *   from this middleware's turn to the response's finalisation.
 * - Names the method the request was handled as. When that is not the
 *   method that was sent, because a form's `POST` named another, the
 *   record carries the sent one too, as `sentMethod`, so it can be matched
 *   to a proxy's own log of the request.
 * - Skips the paths `config('logging.requests.exclude')` lists: an entry
 *   is a whole path, matched exactly, or a folder followed by `/*`, which
 *   matches every path under that folder ({@link RequestLogExclusions}).
 *   A skipped request gets no record here; it keeps its id and its
 *   `X-Request-Id` header.
 *
 * Userland opts in by listing this class on the `globalBeforeMiddleware`
 * field of the `HttpKernel` class in `bootstrap/HttpKernel.ts` (which extends
 * `HttpKernelDefinition`). The framework deliberately does not add it to the
 * global middleware stack so projects can choose ordering and replace it. The
 * class itself is registered as a DI singleton by `LoggingFrameworkModule` so
 * that userland reference resolves through the container in production builds.
 */
export class RequestLoggingMiddleware extends Middleware
{
    private static readonly NO_EXCLUDED_PATHS: readonly string[] = [];

    /**
     * The exclusions parsed from the list config last handed back, kept
     * with that list so a request parses nothing while the list is the
     * same one. Null until the first request reads it.
     */
    private parsedExclusions: { readonly entries: readonly string[]; readonly exclusions: RequestLogExclusions } | null = null;

    public override async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (!config<boolean>("logging.requests.enabled", true))
        {
            return await next();
        }

        const requestPath = context.request.path;

        if (this.shouldSkipPath(requestPath))
        {
            return await next();
        }

        const startedAt = performance.now();

        const writeRequestLogRecord: ResponseFinalisedListener = (response, requestEnding) =>
        {
            this.logRequest(context, response.status, requestEnding, performance.now() - startedAt);
        };

        context.onResponseFinalised(writeRequestLogRecord);

        return await next();
    }

    /**
     * Writes the request's record, once its response is finalised. A
     * request whose client disconnected is written as abandoned; every
     * other request, one that threw and one the shutdown drain ended
     * included, is written with the status it was answered with.
     */
    private logRequest(context: Context, statusCode: number, requestEnding: RequestEnding, elapsed: number): void
    {
        const clientDisconnected = requestEnding === "aborted"
            && RequestAbortClassifier.isServerShutdownAbort(context.request.signal) === false;

        if (clientDisconnected === true)
        {
            this.logAbandonedRequest(context, elapsed, context.request.id);
            return;
        }

        this.logFinishedRequest(context, statusCode, elapsed, context.request.id);
    }

    /**
     * The record for a request whose client disconnected before a
     * response could be sent. It carries no status, since no response
     * reached anyone, and is written at INFO: a visitor leaving a page
     * before it loads is routine, never a server error.
     */
    protected logAbandonedRequest(context: Context, elapsed: number, requestId: string | null): void
    {
        const logContext = this.describeRequest(context, null, elapsed, requestId);

        logContext.clientDisconnected = true;

        log().channel("HTTP").info(
            `${context.request.method} ${context.request.path} -> client disconnected (${this.formatDuration(elapsed)})`,
            logContext
        );
    }

    protected logFinishedRequest(
        context: Context,
        statusCode: number,
        elapsed: number,
        requestId: string | null
    ): void
    {
        const httpChannel = log().channel("HTTP");
        const message = `${context.request.method} ${context.request.path} -> ${statusCode} (${this.formatDuration(elapsed)})`;
        const logContext = this.describeRequest(context, statusCode, elapsed, requestId);

        if (statusCode >= 500)
        {
            httpChannel.error(message, logContext);
            return;
        }

        if (statusCode >= 400)
        {
            httpChannel.warn(message, logContext);
            return;
        }

        httpChannel.info(message, logContext);
    }

    /**
     * What a record says of its request, in the order the fields are
     * written: the method it was handled as, its path, the status it was
     * answered with (`null` for a request that was sent no response) and
     * its duration, then its id, the method it was sent with and the
     * client's address, each only when there is one to give.
     */
    private describeRequest(
        context: Context,
        statusCode: number | null,
        elapsed: number,
        requestId: string | null
    ): Record<string, unknown>
    {
        const logContext: Record<string, unknown> = {
            method: context.request.method,
            path: context.request.path,
        };

        if (statusCode !== null)
        {
            logContext.status = statusCode;
        }

        logContext.durationMs = this.normaliseDuration(elapsed);

        if (requestId !== null)
        {
            logContext.requestId = requestId;
        }

        if (context.request.sentMethod !== context.request.method)
        {
            logContext.sentMethod = context.request.sentMethod;
        }

        if (this.shouldIncludeIp() && context.request.clientIp() !== null)
        {
            logContext.ip = context.request.clientIp();
        }

        return logContext;
    }

    protected shouldIncludeIp(): boolean
    {
        return config<boolean>("logging.requests.includeIp", false);
    }

    protected shouldSkipPath(requestPath: string): boolean
    {
        return this.readExclusions().excludes(requestPath);
    }

    /**
     * The exclusions `logging.requests.exclude` holds now. The setting is
     * read on every request, and its list is parsed again only when
     * config hands back another list than the one parsed last.
     */
    private readExclusions(): RequestLogExclusions
    {
        const entries = config<readonly string[]>(
            "logging.requests.exclude",
            RequestLoggingMiddleware.NO_EXCLUDED_PATHS
        );

        if (this.parsedExclusions === null || this.parsedExclusions.entries !== entries)
        {
            this.parsedExclusions = { entries: entries, exclusions: new RequestLogExclusions(entries) };
        }

        return this.parsedExclusions.exclusions;
    }

    /**
     * Format a raw `performance.now()` delta for display in the log message.
     *
     * Requests that complete in under 1 ms are shown with one decimal place
     * (e.g. `0.3ms`) so the output is informative rather than a flat `0ms`.
     * Requests at or above 1 ms are rounded to the nearest whole millisecond
     * (e.g. `12ms`) — sub-millisecond precision is noise at that scale.
     */
    private formatDuration(elapsedMilliseconds: number): string
    {
        if (elapsedMilliseconds < 1)
        {
            return `${elapsedMilliseconds.toFixed(1)}ms`;
        }

        return `${Math.round(elapsedMilliseconds)}ms`;
    }

    /**
     * Numeric counterpart to {@link formatDuration} for the `durationMs` field
     * stored in the log context. Keeps sub-millisecond values to one decimal
     * place for machine-readable log aggregators; rounds everything else to an
     * integer so the common case stays clean.
     */
    private normaliseDuration(elapsedMilliseconds: number): number
    {
        if (elapsedMilliseconds < 1)
        {
            return parseFloat(elapsedMilliseconds.toFixed(1));
        }

        return Math.round(elapsedMilliseconds);
    }
}

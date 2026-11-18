import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { config } from "@voltis/modules/Config/Helpers/config";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { RequestLogExclusions } from "@voltis/modules/Logging/Middleware/RequestLogExclusions";

const REQUEST_ID_HEADER = "X-Request-Id";

/**
 * Logs every HTTP request as a single record on the `HTTP` channel and tags
 * the response with `X-Request-Id` so client-side log lines can be correlated
 * with server-side records.
 *
 * Behaviour
 * - Generates a UUIDv4 per request via `crypto.randomUUID()`.
 * - Enters a {@link RequestIdProcessor} frame so every downstream log call
 *   automatically carries the same request id without manual threading.
 * - Records timing via `performance.now()` for sub-millisecond accuracy.
 * - Picks log level by status: <400 → INFO, 4xx → WARN, 5xx → ERROR.
 * - Names the method the request was handled as. When that is not the
 *   method that was sent, because a form's `POST` named another, the
 *   record carries the sent one too, as `sentMethod`, so it can be matched
 *   to a proxy's own log of the request.
 * - Skips the paths `config('logging.requests.exclude')` lists: an entry
 *   is a whole path, matched exactly, or a folder followed by `/*`, which
 *   matches every path under that folder ({@link RequestLogExclusions}).
 *   A skipped request gets no log record, no request id and no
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

        const requestId = crypto.randomUUID();
        const startedAt = performance.now();

        context.response.setHeader(REQUEST_ID_HEADER, requestId);

        return await log().runWithRequestId(requestId, async () => {
            return await this.runRequestAndLog(context, next, requestId, startedAt);
        });
    }

    protected async runRequestAndLog(
        context: Context,
        next: MiddlewareNext,
        requestId: string,
        startedAt: number
    ): Promise<HttpResponse>
    {
        try
        {
            const response = await next();
            const elapsed = performance.now() - startedAt;
            this.logFinishedRequest(context, response.status, elapsed, requestId);
            return response;
        }
        catch (error)
        {
            const elapsed = performance.now() - startedAt;
            const errorContext: Record<string, unknown> = {
                method: context.request.method,
                path: context.request.path,
                durationMs: this.normaliseDuration(elapsed),
                requestId: requestId,
                error: error,
            };

            if (context.request.sentMethod !== context.request.method)
            {
                errorContext.sentMethod = context.request.sentMethod;
            }

            if (this.shouldIncludeIp() && context.request.clientIp() !== null)
            {
                errorContext.ip = context.request.clientIp();
            }

            log().channel("HTTP").error("Request handling threw before producing a response", errorContext);
            throw error;
        }
    }

    protected logFinishedRequest(
        context: Context,
        statusCode: number,
        elapsed: number,
        requestId: string
    ): void
    {
        const httpChannel = log().channel("HTTP");
        const message = `${context.request.method} ${context.request.path} -> ${statusCode} (${this.formatDuration(elapsed)})`;
        const logContext: Record<string, unknown> = {
            method: context.request.method,
            path: context.request.path,
            status: statusCode,
            durationMs: this.normaliseDuration(elapsed),
            requestId: requestId,
        };

        if (context.request.sentMethod !== context.request.method)
        {
            logContext.sentMethod = context.request.sentMethod;
        }

        if (this.shouldIncludeIp() && context.request.clientIp() !== null)
        {
            logContext.ip = context.request.clientIp();
        }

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

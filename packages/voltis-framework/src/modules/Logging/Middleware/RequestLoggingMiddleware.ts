import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { config } from "@voltis/modules/Config/Helpers/config";
import { getGlobalRequestIdProcessor } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";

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
 * - Skips paths listed in `config('logging.requests.exclude')` when
     *   `request.path` equals an entry exactly (no wildcards or patterns in v1).
 *
 * Userland opts in by registering this class in
 * `bootstrap/Kernel.ts:globalBeforeMiddleware`. The framework deliberately
 * does not auto-register it so projects can choose ordering and replace it.
 */
export class RequestLoggingMiddleware extends Middleware
{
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

        const requestIdProcessor = getGlobalRequestIdProcessor();

        if (requestIdProcessor === null)
        {
            return await this.runRequestAndLog(context, next, requestId, startedAt);
        }

        return await requestIdProcessor.runWithRequestId(requestId, async () => {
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
            const elapsedMilliseconds = Math.round(performance.now() - startedAt);
            this.logFinishedRequest(context, response.status, elapsedMilliseconds, requestId);
            return response;
        }
        catch (error)
        {
            const elapsedMilliseconds = Math.round(performance.now() - startedAt);
            const errorContext: Record<string, unknown> = {
                method: context.request.method,
                path: context.request.path,
                durationMs: elapsedMilliseconds,
                requestId: requestId,
                error: error,
            };

            if (this.shouldIncludeIp() && context.request.ip !== null)
            {
                errorContext.ip = context.request.ip;
            }

            log().channel("HTTP").error("Request handling threw before producing a response", errorContext);
            throw error;
        }
    }

    protected logFinishedRequest(
        context: Context,
        statusCode: number,
        durationMilliseconds: number,
        requestId: string
    ): void
    {
        const httpChannel = log().channel("HTTP");
        const message = `${context.request.method} ${context.request.path} -> ${statusCode} (${durationMilliseconds}ms)`;
        const logContext: Record<string, unknown> = {
            method: context.request.method,
            path: context.request.path,
            status: statusCode,
            durationMs: durationMilliseconds,
            requestId: requestId,
        };

        if (this.shouldIncludeIp() && context.request.ip !== null)
        {
            logContext.ip = context.request.ip;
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
        const excludedPaths = config<readonly string[]>("logging.requests.exclude", []);

        for (const excludedPath of excludedPaths)
        {
            if (requestPath === excludedPath)
            {
                return true;
            }
        }

        return false;
    }
}

import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import type {
    ExceptionHandlerMapping,
    HttpExceptionHandlerConstructor,
} from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ExceptionHandlerIndex } from "@voltis/modules/ExceptionHandling/ExceptionHandlerIndex";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { assertHandlerResponseIsContextResponse } from "@voltis/modules/Http/ExceptionHandling/assertHandlerResponseIsContextResponse";
import { writeExceptionReport } from "@voltis/modules/Http/ExceptionHandling/writeExceptionReport";

/**
 * Outcome of running the global exception handler chain for a single request.
 *
 * - `response` is non-null when a handler's `render()` produced a response.
 *   The kernel uses it as the final response and skips the framework default
 *   entirely.
 *
 * - `response` is null when no mapping matched, or a mapping matched but its
 *   handler returned null. In both cases the kernel falls through to the
 *   framework default for rendering.
 *
 * - `reported` reflects the post-resolver reporting state. The caller passes
 *   in its current `alreadyReported` and uses this value as the new state
 *   when deciding whether to call the framework default's `report()`. This
 *   preserves the single-log-entry rule across all three layers.
 */
export type GlobalExceptionResolution = {
    readonly response: HttpResponse | null;
    readonly reported: boolean;
};

/**
 * Resolves and runs the global userland exception handler layer for HTTP.
 *
 * Sits between the per-controller handler (`ControllerActionInvoker`) and
 * the framework default (`DefaultExceptionHandler`). Owns the workflow of
 * matching the thrown exception against the registered mappings, resolving
 * the matched handler through DI, and calling `render()` / `report()` in
 * the correct order with the correct single-log semantics.
 *
 * **Dispatch.** Delegates to a generic `ExceptionHandlerIndex` for
 * matching: closest registered ancestor wins, registration order is
 * irrelevant, duplicate registrations are rejected at construction. The
 * resolver itself focuses on the HTTP-specific orchestration around that
 * dispatch — DI resolution, render → report sequencing, and the
 * `alreadyReported` propagation.
 */
export class GlobalExceptionResolver
{
    private readonly handlerIndex: ExceptionHandlerIndex<HttpExceptionHandlerConstructor>;

    public constructor(
        private readonly serviceContainer: ServiceContainer,
        mappings: readonly ExceptionHandlerMapping[]
    )
    {
        this.handlerIndex = new ExceptionHandlerIndex(mappings);
    }

    public async resolveAndRun(
        error: unknown,
        context: Context,
        requestScopedInstanceStore: RequestScopedInstanceStore,
        alreadyReported: boolean
    ): Promise<GlobalExceptionResolution>
    {
        const HandlerClass = this.handlerIndex.findHandlerFor(error);

        if (HandlerClass === null)
        {
            return { response: null, reported: alreadyReported };
        }

        const handler = await this.resolveHandler(HandlerClass, requestScopedInstanceStore);

        // Render and report are independent. report() always runs first
        // when the handler matches — its concern is logging, not response
        // shaping. The single-log-entry rule is preserved by the
        // `alreadyReported` flag: if an upstream layer (per-controller)
        // already reported this exception, this layer's report() is
        // skipped to avoid double-logging.
        if (!alreadyReported)
        {
            const report = handler.report(error, context);
            writeExceptionReport(report, context);
        }

        const handlerResponse = await handler.render(error, context);

        if (handlerResponse !== null)
        {
            // The kernel reads `globalResolution.response` only as a flag
            // (null vs non-null) to decide whether to skip the framework
            // default — the actual response value flows through
            // `context.response`. A fresh HttpResponse here would be
            // silently dropped, leaving the client with the empty
            // `context.response` after `.reset()`. Fail loudly so the
            // misbehaving handler is easy to find.
            assertHandlerResponseIsContextResponse(
                handlerResponse,
                context.response,
                `Global exception handler '${readConstructorName(HandlerClass)}.render()'`
            );
        }

        // Whether render produced a response or returned null, this
        // handler has now reported (or chosen suppress()), so downstream
        // layers must skip their report() — even when the response falls
        // through to the framework default. That's the single-log rule.
        return { response: handlerResponse, reported: true };
    }

    private async resolveHandler(
        HandlerClass: HttpExceptionHandlerConstructor,
        requestScopedInstanceStore: RequestScopedInstanceStore
    ): Promise<HttpExceptionHandler>
    {
        return await this.serviceContainer.resolve(
            HandlerClass,
            requestScopedInstanceStore
        );
    }
}

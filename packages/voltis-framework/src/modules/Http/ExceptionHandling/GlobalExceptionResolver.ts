import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { ExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandler";
import type {
    ExceptionConstructor,
    ExceptionHandlerConstructor,
    ExceptionHandlerMapping,
} from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { DuplicateExceptionMappingError } from "@voltis/modules/Http/ExceptionHandling/DuplicateExceptionMappingError";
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
 * Resolves and runs the global userland exception handler layer.
 *
 * Sits between the per-controller handler (`ControllerActionInvoker`) and the
 * framework default (`DefaultExceptionHandler`). Owns the workflow of
 * matching the thrown exception against the registered mappings, resolving
 * the matched handler through DI, and calling `render()` / `report()` in the
 * correct order with the correct single-log semantics.
 *
 * **Dispatch rule — closest ancestor wins.** At construction, every mapping
 * is flattened into a single `Map<ExceptionConstructor, HandlerConstructor>`.
 * On each thrown exception, the resolver walks the exception's prototype
 * chain (starting at its constructor) and returns the first registered
 * ancestor it finds. This means more specific classes automatically win over
 * their base classes regardless of registration order — userland never has
 * to think about ordering.
 *
 * **Duplicate detection.** Each exception class can be mapped to at most one
 * handler. If a duplicate is detected while building the index, the
 * constructor throws `DuplicateExceptionMappingError` so the misconfiguration
 * surfaces at boot rather than at request time.
 */
export class GlobalExceptionResolver
{
    /**
     * Flattened lookup index built once at construction. Keys are exception
     * class references (not names) and values are handler class references —
     * everything is identity-based, so the index survives minification the
     * same way `instanceof` does.
     */
    private readonly handlerByExceptionClass: ReadonlyMap<ExceptionConstructor, ExceptionHandlerConstructor>;

    public constructor(
        private readonly serviceContainer: ServiceContainer,
        mappings: readonly ExceptionHandlerMapping[]
    )
    {
        this.handlerByExceptionClass = this.buildHandlerIndex(mappings);
    }

    public async resolveAndRun(
        error: unknown,
        context: Context,
        requestScopedInstanceStore: RequestScopedInstanceStore,
        alreadyReported: boolean
    ): Promise<GlobalExceptionResolution>
    {
        const HandlerClass = this.findHandlerForException(error);

        if (HandlerClass === null)
        {
            return { response: null, reported: alreadyReported };
        }

        const handler = await this.resolveHandler(HandlerClass, requestScopedInstanceStore);
        const handlerResponse = await handler.render(error, context);

        if (handlerResponse !== null)
        {
            // Handler chose to render. report() is not called here — consistent
            // with the per-controller pattern. If the handler wants a log entry
            // it must emit one explicitly inside render().
            return { response: handlerResponse, reported: alreadyReported };
        }

        // Render returned null — the handler is either reporting-only, or it
        // looked at the error and decided not to render this time. Either way,
        // its report() runs (subject to the single-log rule) and the response
        // falls through to the framework default.
        if (!alreadyReported)
        {
            const report = handler.report(error, context);
            writeExceptionReport(report, context);
        }

        return { response: null, reported: true };
    }

    /**
     * Flatten all mappings into a single class-keyed index. Same exception
     * class declared on two different mappings — even pointing at the same
     * handler — is rejected loudly so the user fixes the redundancy at boot.
     */
    private buildHandlerIndex(
        mappings: readonly ExceptionHandlerMapping[]
    ): ReadonlyMap<ExceptionConstructor, ExceptionHandlerConstructor>
    {
        const index = new Map<ExceptionConstructor, ExceptionHandlerConstructor>();

        for (const mapping of mappings)
        {
            for (const ExceptionClass of mapping.exceptions)
            {
                const existingHandler = index.get(ExceptionClass);

                if (existingHandler !== undefined)
                {
                    throw new DuplicateExceptionMappingError(
                        ExceptionClass.name,
                        existingHandler.name,
                        mapping.handler.name
                    );
                }

                index.set(ExceptionClass, mapping.handler);
            }
        }

        return index;
    }

    /**
     * Walk the thrown exception's prototype chain looking for the closest
     * registered ancestor. Returns the matching handler class, or null if no
     * ancestor is registered. Identity-based — relies on the same prototype
     * chain that `instanceof` uses, which is why it survives minification.
     */
    private findHandlerForException(error: unknown): ExceptionHandlerConstructor | null
    {
        if (error === null || typeof error !== "object")
        {
            return null;
        }

        let currentClass: unknown = (error as { constructor?: unknown }).constructor;

        while (currentClass !== null && currentClass !== undefined)
        {
            const handler = this.handlerByExceptionClass.get(currentClass as ExceptionConstructor);

            if (handler !== undefined)
            {
                return handler;
            }

            currentClass = Object.getPrototypeOf(currentClass as object);
        }

        return null;
    }

    private async resolveHandler(
        HandlerClass: ExceptionHandlerConstructor,
        requestScopedInstanceStore: RequestScopedInstanceStore
    ): Promise<ExceptionHandler>
    {
        return await this.serviceContainer.resolve(
            HandlerClass,
            requestScopedInstanceStore
        );
    }
}

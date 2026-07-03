import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { CommandContext } from "@voltis/modules/Console/CommandContext";
import type { ConsoleExceptionHandler } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import type {
    ConsoleExceptionHandlerConstructor,
    ConsoleExceptionHandlerMapping,
} from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import { writeConsoleExceptionReport } from "@voltis/modules/Console/ExceptionHandling/writeConsoleExceptionReport";
import { ExceptionHandlerIndex } from "@voltis/modules/ExceptionHandling/ExceptionHandlerIndex";

/**
 * Outcome of running the global console handler chain for one
 * invocation. `exitCode` is non-null when a handler claimed the
 * outcome; `reported` propagates the single-log-entry state exactly
 * as on the HTTP side.
 */
export type ConsoleExceptionResolution = {
    readonly exitCode: number | null;
    readonly reported: boolean;
};

/**
 * Resolves and runs the global userland exception handler layer for
 * the console channel — the CLI sibling of the HTTP
 * `GlobalExceptionResolver`. Sits between the per-command handler
 * (run by `ConsoleCommandInvoker`) and the framework floor
 * (`DefaultConsoleExceptionHandler`).
 *
 * Dispatch delegates to the shared `ExceptionHandlerIndex`: closest
 * registered ancestor wins, duplicates rejected at construction. This
 * class owns the console-specific orchestration — DI resolution,
 * report → render sequencing, and `alreadyReported` propagation.
 */
export class ConsoleExceptionResolver
{
    public static readonly displayName: string = "ConsoleExceptionResolver";

    private readonly handlerIndex: ExceptionHandlerIndex<ConsoleExceptionHandlerConstructor>;
    private readonly serviceContainer: ServiceContainer;

    public constructor(serviceContainer: ServiceContainer, mappings: readonly ConsoleExceptionHandlerMapping[])
    {
        this.serviceContainer = serviceContainer;
        this.handlerIndex = new ExceptionHandlerIndex(mappings);
    }

    public async resolveAndRun(
        error: unknown,
        context: CommandContext,
        requestScopedInstanceStore: RequestScopedInstanceStore,
        alreadyReported: boolean
    ): Promise<ConsoleExceptionResolution>
    {
        const HandlerClass = this.handlerIndex.findHandlerFor(error);

        if (HandlerClass === null)
        {
            return { exitCode: null, reported: alreadyReported };
        }

        const handler = await this.resolveHandler(HandlerClass, requestScopedInstanceStore);

        // Render and report are independent; report() runs first and the
        // `alreadyReported` flag preserves the single-log-entry rule when
        // the per-command layer has already written the entry.
        if (alreadyReported === false)
        {
            const report = handler.report(error, context);
            writeConsoleExceptionReport(report, context);
        }

        const exitCode = await handler.render(error, context);

        return { exitCode: exitCode, reported: true };
    }

    private async resolveHandler(
        HandlerClass: ConsoleExceptionHandlerConstructor,
        requestScopedInstanceStore: RequestScopedInstanceStore
    ): Promise<ConsoleExceptionHandler>
    {
        return await this.serviceContainer.resolve(HandlerClass, requestScopedInstanceStore);
    }
}

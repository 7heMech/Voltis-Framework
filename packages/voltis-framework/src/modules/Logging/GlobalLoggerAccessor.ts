import type { Logger } from "@voltis/modules/Logging/Logger";
import type { RequestIdProcessor } from "@voltis/modules/Logging/Processors/RequestIdProcessor";

/**
 * Cross-bundle global slot for singletons owned by the Logging module.
 *
 * Mirrors {@link GlobalConfigAccessor}'s rationale: when the framework is
 * bundled but userland files (e.g. `config/*.ts`) load via dynamic `import()`
 * from disk, two physical copies of `@voltis/modules/Logging/*` can coexist.
 * Storing bound instances on `globalThis` under a stable Symbol key keeps a
 * single shared copy across every duplicate.
 */
const GLOBAL_LOGGER_SLOT_KEY = Symbol.for("voltis.framework.GlobalLoggerAccessor.slot");

type GlobalLoggerSlot = {
    boundLogger: Logger | null;
    boundRequestIdProcessor: RequestIdProcessor | null;
};

function readSlot(): GlobalLoggerSlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[GLOBAL_LOGGER_SLOT_KEY] as GlobalLoggerSlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalLoggerSlot = {
        boundLogger: null,
        boundRequestIdProcessor: null,
    };

    globalRecord[GLOBAL_LOGGER_SLOT_KEY] = freshSlot;

    return freshSlot;
}

export function setGlobalLogger(logger: Logger): void
{
    readSlot().boundLogger = logger;
}

export function getGlobalLogger(): Logger
{
    const boundLogger = readSlot().boundLogger;

    if (boundLogger === null)
    {
        throw new Error(
            "log() was called before the Logging module finished its default bootstrap. " +
            "Ensure the Application has been instantiated before reading log()."
        );
    }

    return boundLogger;
}

export function setGlobalRequestIdProcessor(requestIdProcessor: RequestIdProcessor): void
{
    readSlot().boundRequestIdProcessor = requestIdProcessor;
}

export function getGlobalRequestIdProcessor(): RequestIdProcessor | null
{
    return readSlot().boundRequestIdProcessor;
}

export function resetGlobalLogger(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_LOGGER_SLOT_KEY];
}

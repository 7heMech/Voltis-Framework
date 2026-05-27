import type { Logger } from "@voltis/modules/Logging/Logger";

/**
 * Cross-bundle global slot for the Logger singleton owned by the Logging module.
 *
 * Mirrors {@link GlobalConfigAccessor}'s rationale: when the framework is
 * bundled but userland files (e.g. `config/*.ts`) load via dynamic `import()`
 * from disk, two physical copies of `@voltis/modules/Logging/*` can coexist.
 * Storing the bound instance on `globalThis` under a stable Symbol key keeps a
 * single shared copy across every duplicate.
 */
const GLOBAL_LOGGER_SLOT_KEY = Symbol.for("voltis.framework.GlobalLoggerAccessor.slot");

type GlobalLoggerSlot = {
    boundLogger: Logger | null;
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

export function resetGlobalLogger(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_LOGGER_SLOT_KEY];
}

/**
 * Whether a Logger is currently bound to the global slot. Mirrors
 * `hasGlobalHashManager` / `hasGlobalEncryptionManager` on the other
 * module accessors — the canonical "is the global ready?" probe.
 *
 * Use this to make conditional logging decisions in code that runs
 * both during framework boot (where the Logger is bound) and in
 * test isolation (where it isn't), without wrapping `getGlobalLogger`
 * in a try/catch and risking swallowing real bugs.
 */
export function hasGlobalLogger(): boolean
{
    return readSlot().boundLogger !== null;
}

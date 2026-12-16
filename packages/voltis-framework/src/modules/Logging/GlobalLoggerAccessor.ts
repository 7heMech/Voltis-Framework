import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { Logger } from "#voltis/modules/Logging/Logger";

/**
 * Global slot for the root `Logger` singleton owned by the Logging
 * module — see {@link GlobalServiceSlot} for the cross-bundle
 * `Symbol.for` rationale every accessor shares. Published during
 * `Application`'s constructor (Phase 1 of the logger bootstrap), so
 * `log()` works from the earliest boot moments onward.
 */
const loggerSlot = new GlobalServiceSlot<Logger>({
    slotKey: "voltis.framework.GlobalLoggerAccessor.slot",
    serviceLabel: "log()",
    bootHint:
        "was called before the Logging module finished its default bootstrap. " +
        "Ensure the Application has been instantiated before reading log().",
});

export function setGlobalLogger(logger: Logger): void
{
    loggerSlot.bind(logger);
}

export function getGlobalLogger(): Logger
{
    return loggerSlot.get();
}

export function resetGlobalLogger(): void
{
    loggerSlot.reset();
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
    return loggerSlot.isBound();
}

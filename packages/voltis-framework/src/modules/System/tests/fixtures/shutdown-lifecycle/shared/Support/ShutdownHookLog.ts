import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/**
 * The shared transcript the shutdown-lifecycle fixture's modules write to.
 *
 * Every userland module in this fixture appends one entry per lifecycle hook
 * it runs, so a test can read back ONE interleaved, ordered log covering all
 * of them — which is the only way to assert cross-module ordering (reverse
 * registration order) and cross-phase ordering (app callbacks before module
 * hooks; userland hooks before framework hooks). A per-module static would
 * record each module's own hooks but say nothing about their relative order.
 *
 * The log is static because Voltis constructs each module once per boot and
 * the test reads it after `Application.shutdown()` settles. A dedicated
 * fixture path keeps Bun's per-path module cache from sharing this state with
 * any other boot scenario; `reset()` clears it between tests in the same file.
 *
 * `scheduleShutdownFailure()` is how a test arms one specific module's
 * `shutdown()` hook to throw. Arming happens AFTER boot, so a test can pick
 * the module by its observed position in the teardown pass rather than
 * depending on filesystem discovery order.
 */
export class ShutdownHookLog
{
    private static readonly hookEntries: string[] = [];
    private static readonly scheduledShutdownFailures = new Map<string, Error>();
    private static readonly shutdownContainersByModule = new Map<string, ServiceContainer>();

    public static reset(): void
    {
        ShutdownHookLog.hookEntries.length = 0;
        ShutdownHookLog.scheduledShutdownFailures.clear();
        ShutdownHookLog.shutdownContainersByModule.clear();
    }

    public static record(entry: string): void
    {
        ShutdownHookLog.hookEntries.push(entry);
    }

    public static get entries(): readonly string[]
    {
        return [...ShutdownHookLog.hookEntries];
    }

    /** Arm `moduleLabel`'s `shutdown()` hook to throw `failure` when it next runs. */
    public static scheduleShutdownFailure(moduleLabel: string, failure: Error): void
    {
        ShutdownHookLog.scheduledShutdownFailures.set(moduleLabel, failure);
    }

    public static scheduledShutdownFailureFor(moduleLabel: string): Error | null
    {
        return ShutdownHookLog.scheduledShutdownFailures.get(moduleLabel) ?? null;
    }

    /** Captures the container instance a module's `shutdown()` hook was handed. */
    public static recordShutdownContainer(moduleLabel: string, container: ServiceContainer): void
    {
        ShutdownHookLog.shutdownContainersByModule.set(moduleLabel, container);
    }

    public static shutdownContainerFor(moduleLabel: string): ServiceContainer | null
    {
        return ShutdownHookLog.shutdownContainersByModule.get(moduleLabel) ?? null;
    }
}

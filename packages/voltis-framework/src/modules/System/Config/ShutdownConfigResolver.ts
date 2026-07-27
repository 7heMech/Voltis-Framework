import { log } from "@voltis/modules/Logging/Helpers/log";
import { InvalidShutdownTimeoutError } from "@voltis/modules/System/Config/InvalidShutdownTimeoutError";
import type { AppShutdownConfigShape, ResolvedShutdownConfig } from "@voltis/modules/System/Config/ShutdownConfig";
import {
    DEFAULT_HTTP_DRAIN_TIMEOUT_MS,
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
    MAXIMUM_SHUTDOWN_TIMEOUT_MS,
} from "@voltis/modules/System/Config/ShutdownConfig";

/**
 * Resolves the optional `app.shutdown` block against the framework
 * defaults, failing the boot loud on malformed values. Stateless —
 * `Application.boot()` hands it the raw block off the config tree and
 * threads the resolved timings to the shutdown coordinator.
 *
 * A present `httpDrainTimeoutMs` above `timeoutMs` is coherent but
 * suspicious — the watchdog would cut the drain short — so that pairing
 * warns rather than fails.
 */
export class ShutdownConfigResolver
{
    public static readonly displayName: string = "ShutdownConfigResolver";

    public static resolve(shutdownShape: AppShutdownConfigShape | null | undefined): ResolvedShutdownConfig
    {
        // A null block is folded into the absent case deliberately — the
        // one place a null is tolerated. A null on either INDIVIDUAL key
        // is rejected by the per-key validation below.
        const shape = shutdownShape ?? {};

        const httpDrainTimeoutMs = ShutdownConfigResolver.validateTimeout(
            "app.shutdown.httpDrainTimeoutMs",
            shape.httpDrainTimeoutMs,
            DEFAULT_HTTP_DRAIN_TIMEOUT_MS,
            0
        );
        const timeoutMs = ShutdownConfigResolver.validateTimeout(
            "app.shutdown.timeoutMs",
            shape.timeoutMs,
            DEFAULT_SHUTDOWN_TIMEOUT_MS,
            1,
            MAXIMUM_SHUTDOWN_TIMEOUT_MS
        );

        if (httpDrainTimeoutMs > timeoutMs)
        {
            log().channel("Application").warn(
                `'app.shutdown.httpDrainTimeoutMs' (${httpDrainTimeoutMs}ms) exceeds the overall ` +
                `'app.shutdown.timeoutMs' (${timeoutMs}ms) — the shutdown watchdog will cut the HTTP drain short.`
            );
        }

        return { httpDrainTimeoutMs: httpDrainTimeoutMs, timeoutMs: timeoutMs };
    }

    private static validateTimeout(
        configKey: string,
        configuredValue: number | undefined,
        defaultMs: number,
        minimumMs: number,
        maximumMs?: number
    ): number
    {
        if (configuredValue === undefined)
        {
            return defaultMs;
        }

        const baseRequirement = minimumMs === 0
            ? "a non-negative safe integer of milliseconds"
            : "a positive safe integer of milliseconds";
        const requirement = maximumMs === undefined
            ? baseRequirement
            : `${baseRequirement} no greater than ${maximumMs}`;

        if (
            typeof configuredValue !== "number"
            || Number.isSafeInteger(configuredValue) === false
            || configuredValue < minimumMs
            || (maximumMs !== undefined && configuredValue > maximumMs)
        )
        {
            throw new InvalidShutdownTimeoutError(configKey, configuredValue, requirement);
        }

        return configuredValue;
    }
}

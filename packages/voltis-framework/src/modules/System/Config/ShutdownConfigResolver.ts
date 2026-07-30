import { log } from "@voltis/modules/Logging/Helpers/log";
import { InvalidShutdownTimeoutError } from "@voltis/modules/System/Config/InvalidShutdownTimeoutError";
import type { ResolvedShutdownConfig } from "@voltis/modules/System/Config/ShutdownConfig";
import {
    DEFAULT_HTTP_DRAIN_TIMEOUT_MS,
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
    MAXIMUM_SHUTDOWN_TIMEOUT_MS,
} from "@voltis/modules/System/Config/ShutdownConfig";

/**
 * The `app.shutdown` block as it comes off the UNVALIDATED config tree —
 * both keys deliberately `unknown` until `validateTimeout` narrows them.
 */
type RawShutdownBlock = {
    readonly httpDrainTimeoutMs?: unknown;
    readonly timeoutMs?: unknown;
};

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

    public static resolve(shutdownShape: unknown): ResolvedShutdownConfig
    {
        const shape = ShutdownConfigResolver.requireShutdownBlockShape(shutdownShape);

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

    /**
     * Narrow the raw `app.shutdown` value off the config tree. A null or
     * absent block means "all defaults" — the one place a nullish value
     * is tolerated (a null on either INDIVIDUAL key is rejected by the
     * per-key validation). A PRESENT block of any other type is a config
     * mistake, not an absence: silently resolving to the framework
     * defaults would ship timings the operator believes they overrode.
     */
    private static requireShutdownBlockShape(shutdownShape: unknown): RawShutdownBlock
    {
        if (shutdownShape === null || shutdownShape === undefined)
        {
            return {};
        }

        if (typeof shutdownShape !== "object" || Array.isArray(shutdownShape))
        {
            throw new InvalidShutdownTimeoutError(
                "app.shutdown",
                shutdownShape,
                "an object with optional 'httpDrainTimeoutMs' and 'timeoutMs' keys"
            );
        }

        return shutdownShape as RawShutdownBlock;
    }

    private static validateTimeout(
        configKey: string,
        configuredValue: unknown,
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

import type { DependencyPathStep } from "@voltis/modules/Container/Types/DependencyPathStep";

type CaptiveResolutionErrorOptions = {
    readonly singletonLabel: string;
    readonly requestScopedLabel: string;
    readonly dependencyPath: readonly DependencyPathStep[];
    readonly isSingletonUnderConstruction: boolean;
};

/**
 * Thrown when a request-scoped service is resolved below a singleton on
 * one resolution path: while the singleton is being built, or later
 * through a resolver its construction handed out. Built, the singleton
 * would keep the instance for good and share it with every request
 * after it. A handed-out resolver resolves against the request store of
 * the resolution that built the singleton, never the request it is
 * serving: it would hand one request's instance to another, fail once
 * that request has ended, or — for a singleton built outside a request
 * — build an instance no request shares.
 *
 * The resolution-time half of the captive-dependency checks. It covers
 * what boot-time graph validation cannot see — above all a factory-
 * built singleton whose factory resolves the service — and its labels
 * are resolution keys, the same keys cycle errors name.
 */
export class CaptiveResolutionError extends Error
{
    public static readonly displayName: string = "CaptiveResolutionError";

    public readonly singletonLabel: string;
    public readonly requestScopedLabel: string;
    /**
     * From the root of the resolution to the request-scoped key, both
     * ends included.
     */
    public readonly dependencyPath: readonly DependencyPathStep[];
    /**
     * True when the singleton was still being built; false when the
     * resolve came through a resolver its construction handed out,
     * after the singleton was built.
     */
    public readonly isSingletonUnderConstruction: boolean;

    public constructor(options: CaptiveResolutionErrorOptions)
    {
        super(CaptiveResolutionError.composeMessage(options));
        this.name = "CaptiveResolutionError";
        this.singletonLabel = options.singletonLabel;
        this.requestScopedLabel = options.requestScopedLabel;
        this.dependencyPath = options.dependencyPath;
        this.isSingletonUnderConstruction = options.isSingletonUnderConstruction;
    }

    private static composeMessage(options: CaptiveResolutionErrorOptions): string
    {
        const renderedPath = options.dependencyPath
            .map((step) => `${step.label} (${step.lifetime})`)
            .join(" -> ");
        const remedy =
            `Register '${options.singletonLabel}' as request-scoped or transient, or take '${options.requestScopedLabel}' ` +
            "per call: as a method argument, or through a request-scoped facade read inside the method.";

        if (options.isSingletonUnderConstruction)
        {
            return (
                `Request-scoped '${options.requestScopedLabel}' was resolved while singleton '${options.singletonLabel}' ` +
                `is still being built: ${renderedPath}. A singleton is built once and kept for the life of the ` +
                `application, so it would keep this instance and share it with every later request. ${remedy}`
            );
        }

        return (
            `Request-scoped '${options.requestScopedLabel}' was resolved through a resolver handed out while singleton ` +
            `'${options.singletonLabel}' was being built: ${renderedPath}. That resolver resolves against the request ` +
            "store of the resolution that built the singleton, never the request it is serving: it would hand one " +
            "request's instance to another, fail once that request has ended, or — for a singleton built outside a " +
            `request — build an instance no request shares. ${remedy}`
        );
    }
}

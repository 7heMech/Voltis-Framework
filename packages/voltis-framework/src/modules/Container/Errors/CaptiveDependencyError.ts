import type { DependencyPathStep } from "#voltis/modules/Container/Types/DependencyPathStep";

type CaptiveDependencyErrorOptions = {
    readonly singletonLabel: string;
    readonly requestScopedLabel: string;
    readonly dependencyPath: readonly DependencyPathStep[];
};

/**
 * Thrown at boot when a singleton's constructor dependencies reach a
 * request-scoped registration — directly, or through transients it
 * holds. A singleton is built once and kept for the life of the
 * application, and a transient it takes is built with it and kept as
 * long, so the request-scoped instance it receives while being built
 * would be shared with every request after it: a cross-request data
 * leak. Graph validation refuses it before the server accepts traffic;
 * the same capture made where validation cannot see, inside a factory,
 * is refused at resolution time with `CaptiveResolutionError`.
 */
export class CaptiveDependencyError extends Error
{
    public static readonly displayName: string = "CaptiveDependencyError";

    public readonly singletonLabel: string;
    public readonly requestScopedLabel: string;
    /**
     * From the singleton to the request-scoped registration it
     * reaches, both ends included.
     */
    public readonly dependencyPath: readonly DependencyPathStep[];

    public constructor(options: CaptiveDependencyErrorOptions)
    {
        super(CaptiveDependencyError.composeMessage(options));
        this.name = "CaptiveDependencyError";
        this.singletonLabel = options.singletonLabel;
        this.requestScopedLabel = options.requestScopedLabel;
        this.dependencyPath = options.dependencyPath;
    }

    private static composeMessage(options: CaptiveDependencyErrorOptions): string
    {
        const renderedPath = options.dependencyPath
            .map((step) => `${step.label} (${step.lifetime})`)
            .join(" -> ");

        return (
            `Singleton '${options.singletonLabel}' depends on request-scoped '${options.requestScopedLabel}': ${renderedPath}. ` +
            "A singleton is built once and kept for the life of the application, and a transient it holds is kept as long, " +
            `so the '${options.requestScopedLabel}' it receives while being built would be shared with every later request. ` +
            `Register '${options.singletonLabel}' as request-scoped or transient, or take '${options.requestScopedLabel}' ` +
            "per call instead of in a constructor: as a method argument, or through a request-scoped facade read inside the method."
        );
    }
}

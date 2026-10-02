import type { InFlightResolution } from "@voltis/modules/Container/Types/InFlightResolution";

/**
 * Follows one top-level resolution — through every nested resolution,
 * and across the factory boundaries `context.resolve` threads it
 * through — and refuses two steps that would close a dependency cycle:
 * re-entering a key the resolution is already constructing, and waiting
 * on another resolution's in-flight construction while that resolution
 * is, directly or through others, waiting on this one.
 */
export class CircularDependencyDetector
{
    private readonly activeResolutionStack: string[];
    private readonly activeResolutionSet: Set<string>;
    private readonly awaitedResolutions: Set<InFlightResolution>;

    public constructor()
    {
        this.activeResolutionStack = [];
        this.activeResolutionSet = new Set();
        this.awaitedResolutions = new Set();
    }

    public enter(resolutionKey: string): void
    {
        if (this.activeResolutionSet.has(resolutionKey))
        {
            const cyclePath = [...this.activeResolutionStack, resolutionKey].join(" -> ");
            throw new Error(`Circular dependency detected while resolving services: ${cyclePath}`);
        }

        this.activeResolutionStack.push(resolutionKey);
        this.activeResolutionSet.add(resolutionKey);
    }

    public exit(resolutionKey: string): void
    {
        const topOfStack = this.activeResolutionStack[this.activeResolutionStack.length - 1];

        if (topOfStack !== resolutionKey)
        {
            throw new Error(
                `Circular dependency detector stack imbalance: expected to exit '${resolutionKey}' but top of stack was '${topOfStack ?? "<empty>"}'.`
            );
        }

        this.activeResolutionStack.pop();
        this.activeResolutionSet.delete(resolutionKey);
    }

    /**
     * Record that this resolution is about to wait on a construction
     * another resolution has in flight — refusing the wait when that
     * resolution is itself, directly or through others, waiting on this
     * one. Neither could ever finish, so the refusal is the same
     * `Circular dependency detected` error `enter` raises, with the path
     * stitched across every resolution the cycle passes through.
     */
    public beginWaitingOn(inFlightResolution: InFlightResolution): void
    {
        const keysAcrossWaitingResolutions = inFlightResolution.originatingDetector.findWaitPathBackTo(
            this,
            inFlightResolution.resolutionKey,
            new Set()
        );

        if (keysAcrossWaitingResolutions !== null)
        {
            const cyclePath = [...this.activeResolutionStack, ...keysAcrossWaitingResolutions].join(" -> ");
            throw new Error(`Circular dependency detected while resolving services: ${cyclePath}`);
        }

        this.awaitedResolutions.add(inFlightResolution);
    }

    public endWaitingOn(inFlightResolution: InFlightResolution): void
    {
        this.awaitedResolutions.delete(inFlightResolution);
    }

    /**
     * Walk the in-flight constructions this resolution is waiting on,
     * looking for `waitingDetector`. Returns the keys under construction
     * along the way — this resolution's own past `contestedKey`, then
     * each awaited resolution's in turn — or null when the walk never
     * reaches it.
     */
    private findWaitPathBackTo(
        waitingDetector: CircularDependencyDetector,
        contestedKey: string,
        visitedDetectors: Set<CircularDependencyDetector>
    ): string[] | null
    {
        if (visitedDetectors.has(this))
        {
            return null;
        }

        visitedDetectors.add(this);

        const keysEnteredAfterContestedKey = this.findKeysEnteredAfter(contestedKey);

        for (const awaitedResolution of this.awaitedResolutions)
        {
            if (awaitedResolution.originatingDetector === waitingDetector)
            {
                return keysEnteredAfterContestedKey;
            }

            const continuedPath = awaitedResolution.originatingDetector.findWaitPathBackTo(
                waitingDetector,
                awaitedResolution.resolutionKey,
                visitedDetectors
            );

            if (continuedPath !== null)
            {
                return [...keysEnteredAfterContestedKey, ...continuedPath];
            }
        }

        return null;
    }

    private findKeysEnteredAfter(resolutionKey: string): string[]
    {
        const resolutionKeyPosition = this.activeResolutionStack.indexOf(resolutionKey);

        if (resolutionKeyPosition === -1)
        {
            return [];
        }

        return this.activeResolutionStack.slice(resolutionKeyPosition + 1);
    }
}

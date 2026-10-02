import type { InFlightResolution } from "@voltis/modules/Container/Types/InFlightResolution";

/**
 * What every position in one top-level resolution shares: the positions
 * currently waiting on another position's in-flight construction, each
 * with the construction it waits on.
 */
type ResolutionChain = {
    readonly awaitedResolutionsByWaitingPath: Map<ResolutionPath, InFlightResolution>;
};

/**
 * One position in a resolution: the key under construction here, and
 * the keys whose construction led to it. A position's key and ancestry
 * are fixed when it is made — every nested resolution descends into a
 * child position of its own, and each `context.resolve` call descends
 * from its factory's position — so sibling resolutions started together
 * (`Promise.all` over `context.resolve` calls) each carry only their own
 * ancestry and never see each other's keys.
 *
 * A path refuses two steps that would close a dependency cycle:
 * descending into a key one of its positions is still constructing, and
 * waiting on another position's in-flight construction while a position
 * below that construction is, directly or through others, waiting on
 * this path.
 *
 * A position's key counts only while its construction is running. Once
 * the resolver marks the construction settled, a resolve issued through
 * a context the construction handed out — a lazy resolver a factory
 * returned, called after the service was built — may ask for that key
 * again.
 */
export class ResolutionPath
{
    private readonly constructedKey: string | null;
    private readonly parentPath: ResolutionPath | null;
    private readonly chain: ResolutionChain;
    private hasConstructionSettled: boolean;

    private constructor(constructedKey: string | null, parentPath: ResolutionPath | null, chain: ResolutionChain)
    {
        this.constructedKey = constructedKey;
        this.parentPath = parentPath;
        this.chain = chain;
        this.hasConstructionSettled = false;
    }

    /** The root of one top-level resolution, before any key is under construction. */
    public static startResolution(): ResolutionPath
    {
        return new ResolutionPath(null, null, { awaitedResolutionsByWaitingPath: new Map() });
    }

    /**
     * The child position that constructs `resolutionKey` from here —
     * refused when a position on this path is still constructing it,
     * since the key would then depend on itself.
     */
    public descendInto(resolutionKey: string): ResolutionPath
    {
        if (this.isConstructing(resolutionKey))
        {
            const cyclePath = [...this.collectConstructedKeys(), resolutionKey].join(" -> ");
            throw new Error(`Circular dependency detected while resolving services: ${cyclePath}`);
        }

        return new ResolutionPath(resolutionKey, this, this.chain);
    }

    /**
     * Record that this position is about to wait on a construction
     * another position has in flight — refusing the wait when a position
     * below that construction is, directly or through others, waiting on
     * this path. Neither could ever finish, so the refusal is the same
     * `Circular dependency detected` error `descendInto` raises, with the
     * path stitched across every resolution the cycle passes through.
     */
    public beginWaitingOn(inFlightResolution: InFlightResolution): void
    {
        const keysAcrossWaitingPositions = this.findWaitPathBackFrom(inFlightResolution.originatingPath, new Set());

        if (keysAcrossWaitingPositions !== null)
        {
            const cyclePath = [...this.collectConstructedKeys(), ...keysAcrossWaitingPositions].join(" -> ");
            throw new Error(`Circular dependency detected while resolving services: ${cyclePath}`);
        }

        this.chain.awaitedResolutionsByWaitingPath.set(this, inFlightResolution);
    }

    public endWaitingOn(): void
    {
        this.chain.awaitedResolutionsByWaitingPath.delete(this);
    }

    /**
     * Record that the construction at this position has finished — it
     * produced its instance or failed. Its key stops counting as under
     * construction, for descents and for waits alike.
     */
    public markConstructionSettled(): void
    {
        this.hasConstructionSettled = true;
    }

    /**
     * Walk from a construction's owning position to every position below
     * it that is itself waiting, and on through what each waits on,
     * looking for a position on this path. Returns the keys along the
     * way — each owner's positions down to its waiting descendant, in
     * turn — or null when the walk never reaches this path.
     */
    private findWaitPathBackFrom(owningPath: ResolutionPath, visitedOwningPaths: Set<ResolutionPath>): string[] | null
    {
        // A construction that has settled holds nothing up: whatever
        // waits on it is released as soon as it runs.
        if (owningPath.hasConstructionSettled)
        {
            return null;
        }

        if (owningPath.isAncestorOrSelfOf(this))
        {
            return [];
        }

        if (visitedOwningPaths.has(owningPath))
        {
            return null;
        }

        visitedOwningPaths.add(owningPath);

        for (const [waitingPath, awaitedResolution] of owningPath.chain.awaitedResolutionsByWaitingPath)
        {
            // A wait made beside the construction rather than below it — on
            // a sibling branch — does not hold the construction up.
            if (owningPath.isAncestorOrSelfOf(waitingPath) === false)
            {
                continue;
            }

            const continuedPath = this.findWaitPathBackFrom(awaitedResolution.originatingPath, visitedOwningPaths);

            if (continuedPath !== null)
            {
                return [...waitingPath.collectConstructedKeysBelow(owningPath), ...continuedPath];
            }
        }

        return null;
    }

    private isConstructing(resolutionKey: string): boolean
    {
        let position: ResolutionPath | null = this;

        while (position !== null)
        {
            if (position.hasConstructionSettled === false && position.constructedKey === resolutionKey)
            {
                return true;
            }

            position = position.parentPath;
        }

        return false;
    }

    private isAncestorOrSelfOf(otherPath: ResolutionPath): boolean
    {
        let position: ResolutionPath | null = otherPath;

        while (position !== null)
        {
            if (position === this)
            {
                return true;
            }

            position = position.parentPath;
        }

        return false;
    }

    /** The keys along the path from the root of the resolution down to this position, settled constructions included. */
    private collectConstructedKeys(): string[]
    {
        return this.collectConstructedKeysBelow(null);
    }

    /** The keys along the path strictly below `ancestorPath` (the whole path when null), down to this position. */
    private collectConstructedKeysBelow(ancestorPath: ResolutionPath | null): string[]
    {
        const constructedKeysFromHereUp: string[] = [];
        let position: ResolutionPath | null = this;

        while (position !== null && position !== ancestorPath)
        {
            if (position.constructedKey !== null)
            {
                constructedKeysFromHereUp.push(position.constructedKey);
            }

            position = position.parentPath;
        }

        return constructedKeysFromHereUp.reverse();
    }
}

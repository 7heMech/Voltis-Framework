import type { DynamicRouteNode } from "#voltis/modules/Http/Routing/Dynamic/DynamicRouteNode";
import type { CompiledRouteMatch, RouteCaptureSpan } from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";

export class DynamicRouteMatcher
{
    private static readonly pathScanStartOffset = 1;

    private readonly rootNode: DynamicRouteNode;
    private readonly compiledRouteCount: number;

    public constructor(rootNode: DynamicRouteNode, compiledRouteCount: number)
    {
        this.rootNode = rootNode;
        this.compiledRouteCount = compiledRouteCount;
    }

    public count(): number
    {
        return this.compiledRouteCount;
    }

    public findMatch(path: string): CompiledRouteMatch | null
    {
        const routeCaptureSpans: RouteCaptureSpan[] = [];

        return this.matchNode(this.rootNode, path, DynamicRouteMatcher.pathScanStartOffset, routeCaptureSpans);
    }

    private matchNode(
        node: DynamicRouteNode,
        path: string,
        cursor: number,
        routeCaptureSpans: RouteCaptureSpan[]
    ): CompiledRouteMatch | null
    {
        if (cursor >= path.length)
        {
            return this.matchEndOfPath(node, path, routeCaptureSpans);
        }

        const segmentStart = cursor;
        const segmentEnd = this.resolveSegmentEnd(path, cursor);

        // An empty segment, from two slashes in a row, matches no route: no
        // static route has one, and a parameter, a wildcard or the start of a
        // greedy capture never takes one. Otherwise `//evil.example/` would
        // match `/:owner/:project` or `/**`, and the trailing-slash redirect
        // would answer with `Location: //evil.example`, another site's
        // address. A greedy capture that has already started takes the rest
        // of the path whole, empty segments included, and never reaches here.
        if (segmentEnd === segmentStart)
        {
            return null;
        }

        const nextCursor = segmentEnd < path.length ? segmentEnd + 1 : path.length;
        const pathSegment = path.slice(segmentStart, segmentEnd);
        const staticRouteMatch = this.matchStaticChild(node, pathSegment, path, nextCursor, routeCaptureSpans);

        if (staticRouteMatch !== null)
        {
            return staticRouteMatch;
        }

        const constrainedRouteMatch = this.matchConstrainedChild(
            node,
            pathSegment,
            path,
            segmentStart,
            segmentEnd,
            nextCursor,
            routeCaptureSpans
        );

        if (constrainedRouteMatch !== null)
        {
            return constrainedRouteMatch;
        }

        const paramRouteMatch = this.matchParamChild(
            node,
            path,
            segmentStart,
            segmentEnd,
            nextCursor,
            routeCaptureSpans
        );

        if (paramRouteMatch !== null)
        {
            return paramRouteMatch;
        }

        const wildcardRouteMatch = this.matchWildcardChild(
            node,
            path,
            segmentStart,
            segmentEnd,
            nextCursor,
            routeCaptureSpans
        );

        if (wildcardRouteMatch !== null)
        {
            return wildcardRouteMatch;
        }

        return this.matchGreedyChild(node, path, segmentStart, routeCaptureSpans);
    }

    private matchEndOfPath(
        node: DynamicRouteNode,
        path: string,
        routeCaptureSpans: RouteCaptureSpan[]
    ): CompiledRouteMatch | null
    {
        if (node.bucket !== null)
        {
            return this.createRouteMatch(node, path, routeCaptureSpans);
        }

        if (node.greedyChild === null)
        {
            return null;
        }

        return this.matchGreedyChild(node, path, path.length, routeCaptureSpans, path.length);
    }

    private matchStaticChild(
        node: DynamicRouteNode,
        pathSegment: string,
        path: string,
        nextCursor: number,
        routeCaptureSpans: RouteCaptureSpan[]
    ): CompiledRouteMatch | null
    {
        const staticChildNode = node.staticChildren.get(pathSegment);

        if (staticChildNode === undefined)
        {
            return null;
        }

        return this.matchNode(staticChildNode, path, nextCursor, routeCaptureSpans);
    }

    private matchConstrainedChild(
        node: DynamicRouteNode,
        pathSegment: string,
        path: string,
        segmentStart: number,
        segmentEnd: number,
        nextCursor: number,
        routeCaptureSpans: RouteCaptureSpan[]
    ): CompiledRouteMatch | null
    {
        if (node.constrainedChild === null || !node.constrainedChild.constraint.test(pathSegment))
        {
            return null;
        }

        return this.matchCapturedChild(
            node.constrainedChild.node,
            path,
            nextCursor,
            routeCaptureSpans,
            segmentStart,
            segmentEnd
        );
    }

    private matchParamChild(
        node: DynamicRouteNode,
        path: string,
        segmentStart: number,
        segmentEnd: number,
        nextCursor: number,
        routeCaptureSpans: RouteCaptureSpan[]
    ): CompiledRouteMatch | null
    {
        if (node.paramChild === null)
        {
            return null;
        }

        return this.matchCapturedChild(
            node.paramChild,
            path,
            nextCursor,
            routeCaptureSpans,
            segmentStart,
            segmentEnd
        );
    }

    private matchWildcardChild(
        node: DynamicRouteNode,
        path: string,
        segmentStart: number,
        segmentEnd: number,
        nextCursor: number,
        routeCaptureSpans: RouteCaptureSpan[]
    ): CompiledRouteMatch | null
    {
        if (node.wildcardChild === null)
        {
            return null;
        }

        return this.matchCapturedChild(
            node.wildcardChild,
            path,
            nextCursor,
            routeCaptureSpans,
            segmentStart,
            segmentEnd
        );
    }

    private matchGreedyChild(
        node: DynamicRouteNode,
        path: string,
        segmentStart: number,
        routeCaptureSpans: RouteCaptureSpan[],
        valueEnd: number = path.length
    ): CompiledRouteMatch | null
    {
        if (node.greedyChild === null)
        {
            return null;
        }

        return this.matchCapturedChild(
            node.greedyChild,
            path,
            path.length,
            routeCaptureSpans,
            segmentStart,
            valueEnd
        );
    }

    private matchCapturedChild(
        node: DynamicRouteNode,
        path: string,
        nextCursor: number,
        routeCaptureSpans: RouteCaptureSpan[],
        valueStart: number,
        valueEnd: number
    ): CompiledRouteMatch | null
    {
        const savedCaptureLength = routeCaptureSpans.length;

        routeCaptureSpans.push({
            valueStart: valueStart,
            valueEnd: valueEnd,
        });

        const routeMatch = this.matchNode(node, path, nextCursor, routeCaptureSpans);

        if (routeMatch !== null)
        {
            return routeMatch;
        }

        routeCaptureSpans.length = savedCaptureLength;

        return null;
    }

    private createRouteMatch(
        node: DynamicRouteNode,
        path: string,
        routeCaptureSpans: RouteCaptureSpan[]
    ): CompiledRouteMatch
    {
        return {
            /**
             * ! is used to assert that the bucket is not null.
             * Because, we know that the bucket is not null at this point.
             * We run a check before this point to ensure that the bucket is not null.
             *
             * materialisedParameters is set to null because, we defer
             * the materialisation of the parameters until the route is matched.
             */
            bucket: node.bucket!,
            path: path,
            captures: routeCaptureSpans.slice(),
            capturedValues: null,
            materialisedParameters: null,
        };
    }

    private resolveSegmentEnd(path: string, cursor: number): number
    {
        let segmentEnd = cursor;

        while (segmentEnd < path.length && path[segmentEnd] !== "/")
        {
            segmentEnd++;
        }

        return segmentEnd;
    }
}

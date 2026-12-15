import { RegexRouteMatcher, type RegexRouteMatcherInput } from "#voltis/modules/Http/Routing/RegexRouteMatcher";
import {
    RoutePatternSegmentKind,
    type RoutePatternSegment,
    type RoutePatternVariant,
} from "#voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";
import { DynamicRouteMatcher } from "#voltis/modules/Http/Routing/Dynamic/DynamicRouteMatcher";
import {
    MutableDynamicRouteNode,
    type DynamicRouteNode,
} from "#voltis/modules/Http/Routing/Dynamic/DynamicRouteNode";
import {
    assignRouteToBucket,
    createMutableCompiledRouteBucket,
    finaliseCompiledRouteBucket,
} from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import type { CompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteRecord";

export type DynamicRouteCompileEntry = {
    readonly record: CompiledRouteRecord;
    readonly variant: RoutePatternVariant;
};

export type CompiledDynamicRouting = {
    readonly dynamicRouteMatcher: DynamicRouteMatcher;
    readonly regexRouteMatcher: RegexRouteMatcher;
    readonly compiledRouteCount: number;
};

export class DynamicRouteCompiler
{
    /** A greedy capture in the regex fallback: empty, or starting with a character other than `/`. */
    private static readonly GREEDY_CAPTURE_PATTERN: string = "((?:[^/].*)?)";

    private readonly entries: readonly DynamicRouteCompileEntry[];
    private readonly rootNode: MutableDynamicRouteNode;
    private readonly regexRouteMatcherInputs: RegexRouteMatcherInput[];
    private readonly dynamicSignatureRegistry: Map<string, CompiledRouteRecord>;
    private dynamicRouteCount: number;

    public constructor(entries: readonly DynamicRouteCompileEntry[])
    {
        this.entries = entries;
        this.rootNode = new MutableDynamicRouteNode();
        this.regexRouteMatcherInputs = [];
        this.dynamicSignatureRegistry = new Map();
        this.dynamicRouteCount = 0;
    }

    public compile(): CompiledDynamicRouting
    {
        for (const entry of this.entries)
        {
            this.registerEntry(entry);
        }

        const regexRouteMatcher = RegexRouteMatcher.compile(this.regexRouteMatcherInputs);

        return {
            dynamicRouteMatcher: new DynamicRouteMatcher(this.finaliseNode(this.rootNode), this.dynamicRouteCount),
            regexRouteMatcher: regexRouteMatcher,
            compiledRouteCount: this.dynamicRouteCount + regexRouteMatcher.count(),
        };
    }

    private registerEntry(entry: DynamicRouteCompileEntry): void
    {
        this.ensureEntryIsNotAmbiguous(entry);

        if (this.tryInsertEntry(entry))
        {
            this.dynamicRouteCount++;
            return;
        }

        this.regexRouteMatcherInputs.push({
            signature: entry.variant.signature,
            regularExpression: this.createFallbackRegularExpression(entry.variant.segments),
            record: entry.record,
        });
    }

    private ensureEntryIsNotAmbiguous(entry: DynamicRouteCompileEntry): void
    {
        const signatureKey = `${entry.record.definition.method}:${entry.variant.signature}`;
        const existingCompiledRouteRecord = this.dynamicSignatureRegistry.get(signatureKey);

        if (existingCompiledRouteRecord !== undefined)
        {
            throw new Error(
                `Ambiguous dynamic route registration detected between ${existingCompiledRouteRecord.definition.path} and ${entry.record.definition.path}.`
            );
        }

        this.dynamicSignatureRegistry.set(signatureKey, entry.record);
    }

    private tryInsertEntry(entry: DynamicRouteCompileEntry): boolean
    {
        let currentNode = this.rootNode;

        for (const segment of entry.variant.segments)
        {
            const nextNode = this.insertSegment(currentNode, segment);

            if (nextNode === null)
            {
                return false;
            }

            currentNode = nextNode;
        }

        if (currentNode.bucket === null)
        {
            currentNode.bucket = createMutableCompiledRouteBucket(entry.record.compiledPath);
        }

        assignRouteToBucket(currentNode.bucket, entry.record);

        return true;
    }

    private insertSegment(
        currentNode: MutableDynamicRouteNode,
        segment: RoutePatternSegment
    ): MutableDynamicRouteNode | null
    {
        switch (segment.kind)
        {
            case RoutePatternSegmentKind.STATIC:
                return this.resolveStaticChild(currentNode, segment.literal);
            case RoutePatternSegmentKind.PARAM:
                return this.resolveParamChild(currentNode, segment);
            case RoutePatternSegmentKind.WILDCARD:
                return this.resolveWildcardChild(currentNode);
            case RoutePatternSegmentKind.GREEDY:
                return this.resolveGreedyChild(currentNode);
            default:
                return null;
        }
    }

    private resolveStaticChild(
        currentNode: MutableDynamicRouteNode,
        literal: string
    ): MutableDynamicRouteNode
    {
        let staticChildNode = currentNode.staticChildren.get(literal);

        if (staticChildNode === undefined)
        {
            staticChildNode = new MutableDynamicRouteNode();
            currentNode.staticChildren.set(literal, staticChildNode);
        }

        return staticChildNode;
    }

    private resolveParamChild(
        currentNode: MutableDynamicRouteNode,
        segment: Extract<RoutePatternSegment, { kind: typeof RoutePatternSegmentKind.PARAM }>
    ): MutableDynamicRouteNode | null
    {
        if (segment.constraint !== null)
        {
            if (currentNode.constrainedChild !== null)
            {
                if (currentNode.constrainedChild.constraintSource !== segment.constraintSource)
                {
                    return null;
                }
            }
            else
            {
                currentNode.constrainedChild = {
                    constraint: segment.constraint,
                    constraintSource: segment.constraintSource ?? "",
                    node: new MutableDynamicRouteNode(),
                };
            }

            return currentNode.constrainedChild.node;
        }

        if (currentNode.paramChild === null)
        {
            currentNode.paramChild = new MutableDynamicRouteNode();
        }

        return currentNode.paramChild;
    }

    private resolveWildcardChild(currentNode: MutableDynamicRouteNode): MutableDynamicRouteNode
    {
        if (currentNode.wildcardChild === null)
        {
            currentNode.wildcardChild = new MutableDynamicRouteNode();
        }

        return currentNode.wildcardChild;
    }

    private resolveGreedyChild(currentNode: MutableDynamicRouteNode): MutableDynamicRouteNode
    {
        if (currentNode.greedyChild === null)
        {
            currentNode.greedyChild = new MutableDynamicRouteNode();
        }

        return currentNode.greedyChild;
    }

    private finaliseNode(node: MutableDynamicRouteNode): DynamicRouteNode
    {
        const staticChildren = new Map<string, DynamicRouteNode>();

        for (const [segment, staticChildNode] of node.staticChildren)
        {
            staticChildren.set(segment, this.finaliseNode(staticChildNode));
        }

        return Object.freeze({
            staticChildren: staticChildren,
            constrainedChild: node.constrainedChild === null
                ? null
                : Object.freeze({
                    constraint: node.constrainedChild.constraint,
                    constraintSource: node.constrainedChild.constraintSource,
                    node: this.finaliseNode(node.constrainedChild.node),
                }),
            paramChild: node.paramChild === null ? null : this.finaliseNode(node.paramChild),
            wildcardChild: node.wildcardChild === null ? null : this.finaliseNode(node.wildcardChild),
            greedyChild: node.greedyChild === null ? null : this.finaliseNode(node.greedyChild),
            bucket: node.bucket === null ? null : finaliseCompiledRouteBucket(node.bucket),
        });
    }

    private createFallbackRegularExpression(segments: readonly RoutePatternSegment[]): RegExp
    {
        if (segments.length === 0)
        {
            return /^\/$/;
        }

        const lastSegment = segments[segments.length - 1];
        const hasGreedyTail = lastSegment?.kind === RoutePatternSegmentKind.GREEDY && segments.length > 1;
        // A trailing greedy wildcard must also match when the path ends at the
        // previous segment, mirroring trie behaviour where it captures an empty string.
        const patternSegments = hasGreedyTail ? segments.slice(0, -1) : segments;
        const routePattern = patternSegments.map((segment) => {

            // As in the trie, no capture starts on an empty segment: a
            // parameter or a wildcard takes at least one character, and a
            // greedy capture is empty or starts with a character other than `/`.
            switch (segment.kind)
            {
                case RoutePatternSegmentKind.STATIC:
                    return this.escapeRegularExpression(segment.literal);
                case RoutePatternSegmentKind.PARAM:
                    if (segment.constraintSource !== null)
                    {
                        return `((?=[^/])(?:${segment.constraintSource}))`;
                    }

                    return "([^/]+)";
                case RoutePatternSegmentKind.WILDCARD:
                    return "([^/]+)";
                case RoutePatternSegmentKind.GREEDY:
                    return DynamicRouteCompiler.GREEDY_CAPTURE_PATTERN;
                default:
                    return "";
            }

        }).join("/");

        if (hasGreedyTail)
        {
            return new RegExp(`^/${routePattern}(?:/${DynamicRouteCompiler.GREEDY_CAPTURE_PATTERN})?$`);
        }

        return new RegExp(`^/${routePattern}$`);
    }

    private escapeRegularExpression(value: string): string
    {
        return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
}

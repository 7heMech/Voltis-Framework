import type {
    CompiledRouteBucket,
    MutableCompiledRouteBucket,
} from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";

export type MutableDynamicRouteConstrainedChild = {
    constraint: RegExp;
    constraintSource: string;
    node: MutableDynamicRouteNode;
};

export type DynamicRouteConstrainedChild = {
    readonly constraint: RegExp;
    readonly constraintSource: string;
    readonly node: DynamicRouteNode;
};

export type DynamicRouteNode = {
    readonly staticChildren: ReadonlyMap<string, DynamicRouteNode>;
    readonly constrainedChild: DynamicRouteConstrainedChild | null;
    readonly paramChild: DynamicRouteNode | null;
    readonly wildcardChild: DynamicRouteNode | null;
    readonly greedyChild: DynamicRouteNode | null;
    readonly bucket: CompiledRouteBucket | null;
};

export class MutableDynamicRouteNode
{
    public readonly staticChildren: Map<string, MutableDynamicRouteNode> = new Map();
    public constrainedChild: MutableDynamicRouteConstrainedChild | null = null;
    public paramChild: MutableDynamicRouteNode | null = null;
    public wildcardChild: MutableDynamicRouteNode | null = null;
    public greedyChild: MutableDynamicRouteNode | null = null;
    public bucket: MutableCompiledRouteBucket | null = null;
}

export const RoutePatternSegmentKind = {
    STATIC: "static",
    PARAM: "param",
    WILDCARD: "wildcard",
    GREEDY: "greedy",
} as const;

export type RoutePatternSegmentKind = typeof RoutePatternSegmentKind[keyof typeof RoutePatternSegmentKind];

type StaticRoutePatternSegment = {
    kind: typeof RoutePatternSegmentKind.STATIC;
    literal: string;
};

type ParamRoutePatternSegment = {
    kind: typeof RoutePatternSegmentKind.PARAM;
    name: string;
    optional: boolean;
    constraint: RegExp | null;
    constraintSource: string | null;
};

type WildcardRoutePatternSegment = {
    kind: typeof RoutePatternSegmentKind.WILDCARD;
    name: "wildcard";
};

type GreedyRoutePatternSegment = {
    kind: typeof RoutePatternSegmentKind.GREEDY;
    name: "greedyWildcard";
};

export type RoutePatternSegment =
    | StaticRoutePatternSegment
    | ParamRoutePatternSegment
    | WildcardRoutePatternSegment
    | GreedyRoutePatternSegment;

export type RoutePatternVariant = {
    readonly matchPath: string;
    readonly segments: readonly RoutePatternSegment[];
    readonly parameterNames: readonly string[];
    readonly signature: string;
    readonly specificityVector: readonly number[];
    readonly isStatic: boolean;
};

/**
 * One object or array on the walk's current path, with the property
 * names still to visit.
 */
export type JsonCycleFrame = {
    readonly container: object;
    readonly pathSegments: readonly string[];
    readonly propertyNames: readonly string[];
    readonly isArray: boolean;
    nextPropertyIndex: number;
};

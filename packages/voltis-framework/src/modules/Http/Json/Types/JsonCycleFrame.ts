/**
 * One object or array on the walk's current path: the segment naming
 * it within the value that encloses it (empty for the root), and the
 * properties still to visit. An object's own enumerable string keys are
 * listed once, as the serialisation lists them; an array's indices are
 * counted up to the length read when it was opened, never listed.
 */
export type JsonCycleFrame =
    | {
        readonly kind: "object";
        readonly container: object;
        readonly segment: string;
        readonly propertyNames: readonly string[];
        nextPropertyIndex: number;
    }
    | {
        readonly kind: "array";
        readonly container: object;
        readonly segment: string;
        readonly length: number;
        nextPropertyIndex: number;
    };

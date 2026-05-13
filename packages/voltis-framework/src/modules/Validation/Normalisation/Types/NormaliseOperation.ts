/**
 * Callback signature for the `DataNormaliser.transform(path, fn)`
 * escape hatch. Receives the current value at each concrete path
 * (after wildcard expansion) and returns the replacement. Async is
 * allowed — `DataNormaliser` awaits every op before running the next.
 */
export type TransformFunction = (value: unknown) => unknown | Promise<unknown>;

/**
 * Discriminated union of every operation kind a `DataNormaliser`
 * chain can record.
 *
 * The chain records ops structurally instead of applying them
 * eagerly so the builder can stay lazy: `.toResult()` is memoised,
 * and the apply step lives in a single typed dispatch inside
 * `DataNormaliser`. New ops are added by extending this union and
 * the dispatch — there is no plugin / extension surface here.
 */
export type NormaliseOperation =
    | { type: "trim";               paths: readonly string[] }
    | { type: "collapseWhitespace"; paths: readonly string[] }
    | { type: "toLowerCase";        paths: readonly string[] }
    | { type: "toUpperCase";        paths: readonly string[] }
    | { type: "split";              path: string;  separator: string | RegExp }
    | { type: "toNumber";           paths: readonly string[] }
    | { type: "toInteger";          paths: readonly string[] }
    | { type: "toBoolean";          paths: readonly string[] }
    | { type: "toDate";             paths: readonly string[] }
    | { type: "unique";             path: string }
    | { type: "default";            path: string;  value: unknown }
    | { type: "set";                path: string;  value: unknown }
    | { type: "remove";             paths: readonly string[] }
    | { type: "rename";             fromPath: string; toPath: string }
    | { type: "transform";          path: string;  fn: TransformFunction };

/**
 * One entry point's target in a published `package.json`: the
 * declaration file a type-check reads, and the source file a runtime
 * loads. `types` is written first, since a resolver takes the first
 * condition that fits.
 */
export type ConditionalTarget = {
    readonly types: string;
    readonly default: string;
};

import type { CteNode } from "#voltis/modules/Database/Query/Ast/SourceNode";

/**
 * The names one statement level brings into scope: its source aliases
 * (from, joins, a write's target and its from / using sources), the
 * named queries its `with` clause declares (by name, with the
 * declaration — the truth a source under that name expands from), the
 * windows it names, and the two scope-local references only a
 * particular clause admits — `excluded` inside an `on conflict … do
 * update` arm, `merge_action()` inside a merge's `returning`.
 */
export type ScopeFrame = {
    readonly aliases: ReadonlySet<string>;
    readonly ctes: ReadonlyMap<string, CteNode>;
    readonly windowNames: ReadonlySet<string>;
    readonly allowsExcluded: boolean;
    readonly allowsMergeAction: boolean;
};

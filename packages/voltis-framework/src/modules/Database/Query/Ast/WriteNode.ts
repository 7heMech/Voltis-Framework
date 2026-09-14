import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { MergeMatch } from "@voltis/modules/Database/Query/Ast/MergeMatch";

/** One `column = value` in an update, an `on conflict … do update`, or a merge arm. */
export type AssignmentNode = {
    readonly kind: "assignment";
    readonly column: string;
    readonly value: ExpressionNode;
};

/** What an `on conflict` names: a column list, or a constraint by name; `null` on the node is the bare `on conflict do nothing`. */
export type OnConflictTargetNode =
    | { readonly kind: "columns"; readonly columns: readonly string[] }
    | { readonly kind: "constraint"; readonly name: string };

export type OnConflictNode = {
    readonly kind: "on_conflict";
    readonly target: OnConflictTargetNode | null;
    readonly action:
        | { readonly kind: "do_nothing" }
        | { readonly kind: "do_update"; readonly assignments: readonly AssignmentNode[]; readonly where: ExpressionNode | null };
};

export type MergeArmNode = {
    readonly kind: "merge_arm";
    readonly match: MergeMatch;
    readonly condition: ExpressionNode | null;
    readonly action:
        | { readonly kind: "update"; readonly assignments: readonly AssignmentNode[] }
        | { readonly kind: "insert"; readonly columns: readonly string[]; readonly values: readonly ExpressionNode[] }
        | { readonly kind: "delete" }
        | { readonly kind: "do_nothing" };
};

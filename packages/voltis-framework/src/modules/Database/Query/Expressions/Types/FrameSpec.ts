import type { FrameBoundKind } from "#voltis/modules/Database/Query/Ast/FrameBoundKind";
import type { FrameMode } from "#voltis/modules/Database/Query/Ast/FrameMode";

/** One frame bound; `offset` only for `Preceding` / `Following`. */
export type FrameBoundSpec = {
    readonly bound: FrameBoundKind;
    readonly offset?: number;
};

/** A window frame — `rows` / `range` between two bounds (the end defaults to the current row). */
export type FrameSpec = {
    readonly mode: FrameMode;
    readonly start: FrameBoundSpec;
    readonly end?: FrameBoundSpec;
};

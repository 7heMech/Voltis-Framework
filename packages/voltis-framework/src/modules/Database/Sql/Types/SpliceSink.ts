import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * Where a splice writes: the text pieces and the binds of ONE statement
 * under construction, shared by every party that contributes to it —
 * the fragment splicer, a spliced expression, a spliced builder — so
 * the bind numbering is one sequence from the first placeholder to the
 * last. A parameter is pushed BEFORE its placeholder is written: the
 * placeholder's number is the parameter's 1-based position.
 */
export type SpliceSink = {
    readonly textPieces: string[];
    readonly parameters: DatabaseValue[];
};

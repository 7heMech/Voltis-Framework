import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DeclaredLock } from "@voltis/modules/Database/Types/DeclaredLock";

/**
 * Where a splice writes: the text pieces and the binds of ONE statement
 * under construction, shared by every party that contributes to it —
 * the fragment splicer, a spliced expression, a spliced builder — so
 * the bind numbering is one sequence from the first placeholder to the
 * last. A parameter is pushed BEFORE its placeholder is written: the
 * placeholder's number is the parameter's 1-based position.
 *
 * `declaredLock` is set by the grammar the moment it writes a lock
 * clause into the statement — the builder's own, or one spliced in —
 * so the compiler finishing the statement can carry the fact onto the
 * `CompiledStatement`; the first lock recorded wins.
 */
export type SpliceSink = {
    readonly textPieces: string[];
    readonly parameters: DatabaseValue[];
    declaredLock: DeclaredLock | null;
};

import type { MergeArmBuilder } from "#voltis/modules/Database/Query/Builders/MergeArmBuilder";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { WriteTarget } from "#voltis/modules/Database/Query/Builders/Types/WriteScope";

/**
 * The actions each match admits, as Postgres defines them: a matched
 * row (and one not matched by source) can be updated, deleted or left
 * alone; a row not matched in the target can only be inserted or left
 * alone. One runtime arm builder carries every action; these lenses
 * name the legal subset per match, so the illegal action is a compile
 * error before it is a runtime refusal.
 */
export type MatchedArm<Target extends WriteTarget, Source extends SourceLike> =
    Pick<MergeArmBuilder<Target, Source>, "thenUpdate" | "thenDelete" | "thenDoNothing">;

export type NotMatchedArm<Target extends WriteTarget, Source extends SourceLike> =
    Pick<MergeArmBuilder<Target, Source>, "thenInsert" | "thenDoNothing">;

export type NotMatchedBySourceArm<Target extends WriteTarget, Source extends SourceLike> =
    Pick<MergeArmBuilder<Target, Source>, "thenUpdate" | "thenDelete" | "thenDoNothing">;

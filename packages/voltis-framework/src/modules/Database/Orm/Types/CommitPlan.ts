import type { OwnedPartsRefresh } from "#voltis/modules/Database/Orm/Types/OwnedPartsRefresh";
import type { PlannedWrite } from "#voltis/modules/Database/Orm/Types/PlannedWrite";
import type { StagedEntry } from "#voltis/modules/Database/Orm/Types/StagedEntry";

/**
 * What one commit does: the staged entries it takes, written or not —
 * an object with nothing changed is taken without a write — and, when
 * any of them needs one, its writes in the order they go out and the
 * one connection they go through.
 */
export type CommitPlan =
    | {
        readonly outcome: "nothing-to-write";
        readonly committedEntries: readonly StagedEntry[];
    }
    | {
        readonly outcome: "writes";
        readonly committedEntries: readonly StagedEntry[];
        readonly connectionName: string;
        readonly writes: readonly PlannedWrite[];

        /** The owners whose parts change, with the parts each owns after. */
        readonly ownedPartsRefreshes: readonly OwnedPartsRefresh[];
    };

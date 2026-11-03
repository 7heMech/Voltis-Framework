import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { DomainEventHolder } from "@voltis/modules/Domain/Types/DomainEventHolder";
import type { EntityIdentityCarrier } from "@voltis/modules/Domain/Types/EntityIdentityCarrier";

/**
 * What one commit hands on as events, captured when it is planned: each
 * aggregate root it takes that holds domain events, with how many it
 * held then — the most the commit releases from it — and the events
 * declared on the `commit()` call, or `null` when none were.
 */
export type CommitEventCapture = {
    readonly countedRoots: readonly {
        readonly root: DomainEventHolder & EntityIdentityCarrier;
        readonly eventCount: number;
    }[];
    readonly declaredEvents: NonNullable<CommitOptions["events"]> | null;
};

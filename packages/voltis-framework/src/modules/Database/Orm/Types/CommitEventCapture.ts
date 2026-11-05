import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import type { DomainEventHolder } from "@voltis/modules/Domain/Types/DomainEventHolder";
import type { EntityIdentityCarrier } from "@voltis/modules/Domain/Types/EntityIdentityCarrier";

/**
 * What one commit hands on as events, captured when it is planned: each
 * aggregate root it takes that holds domain events, with the events it
 * held then — the only ones the commit releases from it — and the
 * events declared on the `commit()` call, or `null` when none were.
 */
export type CommitEventCapture = {
    readonly capturedRoots: readonly {
        readonly root: DomainEventHolder & EntityIdentityCarrier;
        readonly events: readonly DomainEvent[];
    }[];
    readonly declaredEvents: NonNullable<CommitOptions["events"]> | null;
};

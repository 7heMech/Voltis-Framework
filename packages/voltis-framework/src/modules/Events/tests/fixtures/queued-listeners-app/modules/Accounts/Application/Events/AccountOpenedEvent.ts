import type { Instant } from "#voltis/modules/DateTime/Instant";
import { AccountEvent } from "./AccountEvent";

// An application event of plain data and an Instant, which a queued
// listener can receive. Its getter lets a suite see that the event a
// queued listener hears keeps its class's behaviour.
export class AccountOpenedEvent extends AccountEvent
{
    public constructor(
        public readonly accountId: string,
        public readonly openedAt: Instant,
        public readonly tags: readonly string[]
    )
    {
        super();
    }

    public get summary(): string
    {
        return `Account ${this.accountId} opened with ${this.tags.length} tags`;
    }
}

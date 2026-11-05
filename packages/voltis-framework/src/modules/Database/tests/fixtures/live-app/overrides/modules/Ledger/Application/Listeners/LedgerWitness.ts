// Composed over `live-app` as `modules/Ledger/Application/Listeners/LedgerWitness.ts`.
import { RequestScope } from "@voltis/modules/Container/main";
import type { SubscriptionRegistrar } from "@voltis/modules/Events/main";

import { Subscriber } from "../../../../shared/Application/Listeners/Subscriber";
import { AccountOpened } from "../../Domain/Events/AccountOpened";
import { AccountRenamed } from "../../Domain/Events/AccountRenamed";
import type { LedgerProbeInterface } from "../Contracts/LedgerProbeInterface";
import { StatementIssuedEvent } from "../Events/StatementIssuedEvent";
import { DeliveryLog } from "../Services/DeliveryLog";

// Records each event it hears, with what a second connection could see at
// that moment, so an assembled case can tell a delivery after the COMMIT
// from one before it. An account opened for `explosive` makes it fail.
export class LedgerWitness extends Subscriber
{
    public constructor(
        private readonly deliveries: DeliveryLog,
        private readonly probe: LedgerProbeInterface,
    )
    {
        super();
    }

    public static subscribe(events: SubscriptionRegistrar<LedgerWitness>): void
    {
        events.on(AccountOpened, (witness, event) => witness.hearOpened(event));
        events.on(AccountRenamed, (witness, event) => witness.hearRenamed(event));
        events.on(StatementIssuedEvent, (witness, event) => witness.hearStatement(event));
    }

    public async hearOpened(event: AccountOpened): Promise<void>
    {
        if (event.owner === "explosive")
        {
            throw new Error("The ledger witness failed.");
        }

        await this.record("AccountOpened", event.owner, Number(event.getAggregateId()));
    }

    public async hearRenamed(event: AccountRenamed): Promise<void>
    {
        await this.record("AccountRenamed", event.owner, Number(event.getAggregateId()));
    }

    public async hearStatement(event: StatementIssuedEvent): Promise<void>
    {
        await this.record("StatementIssuedEvent", event.owner, event.accountId);
    }

    private async record(eventName: string, owner: string, accountId: number): Promise<void>
    {
        this.deliveries.record({
            event: eventName,
            owner: owner,
            accountId: accountId,
            rowsVisibleElsewhere: await this.probe.visibleRowCount(owner),
            insideScope: RequestScope.currentFrame() !== null,
        });
    }
}

// Composed over `live-app` as `modules/Ledger/Application/Services/DeliveryLog.ts`.
// One delivery a listener heard: the event, the account it concerns, what
// another connection could see then, and whether a request scope ran
// around it.
export type LedgerDelivery = {
    readonly event: string;
    readonly owner: string;
    readonly accountId: number;
    readonly rowsVisibleElsewhere: number;
    readonly insideScope: boolean;
};

// Every delivery the module's witness heard. One for the whole process, so
// a later request can read what an earlier one's listeners did.
export class DeliveryLog
{
    private readonly recordedDeliveries: LedgerDelivery[] = [];

    public record(delivery: LedgerDelivery): void
    {
        this.recordedDeliveries.push(delivery);
    }

    public all(): readonly LedgerDelivery[]
    {
        return [...this.recordedDeliveries];
    }
}

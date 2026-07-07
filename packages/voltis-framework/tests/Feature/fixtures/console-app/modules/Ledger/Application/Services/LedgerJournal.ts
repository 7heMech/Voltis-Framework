// The DI-proof service: RecordEntryCommand injects this through its
// constructor, and the receipt it computes surfaces on stdout — so a
// dispatch that exits 0 with `recorded entry:<amount>` proves the scan →
// manifest → class load → constructor DI chain end to end.
export class LedgerJournal
{
    public record(amount: string): string
    {
        return `entry:${amount}`;
    }
}

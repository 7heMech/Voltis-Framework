// What the tree's job did, for a suite to read: the label of every run, in
// the order they ran, and an observer a suite can set to look at the world
// at the moment a run happens. A suite resets it after each case.
export class ShipmentLedger
{
    private static readonly recordedRuns: string[] = [];
    private static runObserver: ((label: string) => void) | null = null;

    public static get runs(): readonly string[]
    {
        return [...ShipmentLedger.recordedRuns];
    }

    public static recordRun(label: string): void
    {
        ShipmentLedger.recordedRuns.push(label);
        ShipmentLedger.runObserver?.(label);
    }

    public static observeRuns(observer: (label: string) => void): void
    {
        ShipmentLedger.runObserver = observer;
    }

    public static reset(): void
    {
        ShipmentLedger.recordedRuns.length = 0;
        ShipmentLedger.runObserver = null;
    }
}

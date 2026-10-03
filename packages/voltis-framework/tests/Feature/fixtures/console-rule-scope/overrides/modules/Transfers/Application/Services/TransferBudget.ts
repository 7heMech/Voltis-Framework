// Composed over `console-app` as `modules/Transfers/Application/Services/TransferBudget.ts`.
//
// Per-invocation state, registered request-scoped in TransfersModule. The
// daily-limit rule records every amount it checks here, and the transfer
// commands print how many checks their own budget holds — so the output
// shows whether the rule and the command were handed the same instance.
export class TransferBudget
{
    private readonly checkedAmounts: number[] = [];

    public recordCheck(amount: number): void
    {
        this.checkedAmounts.push(amount);
    }

    public checksRecorded(): number
    {
        return this.checkedAmounts.length;
    }
}

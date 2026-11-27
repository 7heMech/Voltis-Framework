/**
 * Work a case started and did not await, as code that forgets an `await`
 * leaves work running past the end of its request or its transaction.
 *
 * It is handed back inside an object, never as the promise itself, so
 * the scope or transaction that started it does not wait for it: a
 * promise returned from an `async` callback is awaited by whatever
 * awaits the callback. A case reads the work's result from `settled`
 * once it has opened the gate.
 */
export class LeftRunningWork<ResultType>
{
    public static readonly displayName: string = "LeftRunningWork";

    private constructor(
        /** Resolves with what the work returned, or rejects with what it threw. */
        public readonly settled: Promise<ResultType>
    ) {}

    /**
     * Starts `work` once `gate` resolves, and returns at once, without
     * waiting for either. A case resolves the gate after the scope or
     * transaction around the call has ended.
     */
    public static startAfter<ResultType>(gate: Promise<void>, work: () => Promise<ResultType>): LeftRunningWork<ResultType>
    {
        const settled = (async () =>
        {
            await gate;

            return await work();
        })();

        return new LeftRunningWork<ResultType>(settled);
    }
}

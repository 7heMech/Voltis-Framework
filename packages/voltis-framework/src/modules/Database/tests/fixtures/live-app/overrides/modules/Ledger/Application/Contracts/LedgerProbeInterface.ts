// Composed over `live-app` as `modules/Ledger/Application/Contracts/LedgerProbeInterface.ts`.
// What the Application layer asks of the database to show when an event
// was delivered, and to make a transaction fail as a server would.
export interface LedgerProbeInterface
{
    // The rows held for this owner, as a connection outside any transaction
    // of the request sees them: only what has been committed.
    visibleRowCount(owner: string): Promise<number>;

    // Makes the server answer with a serialization failure, which a
    // transaction with retries left runs again.
    failWithSerializationFailure(): Promise<void>;

    // Makes the server end the connection the calling code's transaction
    // runs on.
    terminateOwnConnection(): Promise<void>;
}

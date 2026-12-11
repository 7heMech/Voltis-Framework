// Composed over `live-app` as `modules/Ledger/Infrastructure/Services/PostgresLedgerProbe.ts`.
import { db } from "#voltis/modules/Database/main";

import type { LedgerProbeInterface } from "../../Application/Contracts/LedgerProbeInterface";

// Reads through the `observer` connection, a pool of its own that no
// transaction of the request's default connection runs on, so a row is
// visible there only once it has been committed.
export class PostgresLedgerProbe implements LedgerProbeInterface
{
    public async visibleRowCount(owner: string): Promise<number>
    {
        return await db("observer").scalar<number>(
            "select count(*)::int from voltis_live_events_accounts where owner = :owner",
            { owner: owner }
        );
    }

    public async failWithSerializationFailure(): Promise<void>
    {
        await db().statement("do $$ begin raise exception 'failed for the retry' using errcode = '40001'; end $$");
    }

    public async terminateOwnConnection(): Promise<void>
    {
        await db().statement("select pg_terminate_backend(pg_backend_pid())");
    }
}

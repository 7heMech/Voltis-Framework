import { Command, defineSignature } from "@voltis/modules/Console/main";
import { db } from "@voltis/modules/Database/main";

// The transaction-running probe command, dispatched two ways by the
// channel tests. Spawned one-shot (`bun main.ts db:trx-probe`) it runs
// its OWN real transaction — commit, hook queue, pool release — and
// the process must then exit naturally. Called in-process through
// `callCommand` while a transaction is ambiently active, the same
// `db().transaction(...)` composes as a savepoint scope on the
// caller's connection instead — which the caller proves by reading
// the recorded `pg_backend_pid()` back inside its own span. The test
// that dispatches it owns creating `voltis_live_trx_probe`
// (`source text, backend_pid int`).
export class TransactionProbeCommand extends Command
{
    public static readonly signature = defineSignature("db:trx-probe");

    public static readonly description = "Run one transaction recording this session's backend pid.";

    public async handle(): Promise<number>
    {
        const rowTotal = await db().transaction(async (transaction) =>
        {
            transaction.afterCommit(() =>
            {
                this.io.line("DB_TRX_PROBE_HOOK_RAN");
            });

            await transaction.insert(
                "insert into voltis_live_trx_probe (source, backend_pid) values ('command', pg_backend_pid())"
            );

            return await transaction.scalar<string>("select count(*)::text from voltis_live_trx_probe");
        });

        this.io.line(`DB_TRX_PROBE_OK:${String(rowTotal)}`);

        return Command.SUCCESS;
    }
}

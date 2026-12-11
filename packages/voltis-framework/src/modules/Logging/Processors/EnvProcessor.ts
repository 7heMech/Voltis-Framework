import { config } from "#voltis/modules/Config/Helpers/config";
import type { ProcessorContract } from "#voltis/modules/Logging/Contracts/ProcessorContract";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";

/**
 * Attaches `extra.env` with the current `app.environment` value.
 *
 * Reads from the global config repository at log time so changes from
 * `config.set('app.environment', ...)` (rare, but supported) propagate
 * immediately. If the config repository is not yet bootstrapped (e.g. a log
 * call escapes between bootstrap phases) the lookup is skipped and a one-line
 * diagnostic is written to stderr — `log()` cannot be used here without
 * risking recursive dispatch through this same processor.
 */
export class EnvProcessor implements ProcessorContract
{
    public process(record: LogRecord): LogRecord
    {
        try
        {
            const environmentName = config<string>("app.environment");

            if (environmentName !== undefined)
            {
                record.extra.env = environmentName;
            }
        }
        catch (error: unknown)
        {
            // Cannot use `log()` here — this processor runs inside log dispatch; a
            // nested log would re-enter processors and recurse. `config()` is also
            // unavailable, so we surface this rare bootstrap-order edge case on stderr.
            // eslint-disable-next-line no-console -- a processor runs inside log dispatch, so logging from it would recurse
            console.error(
                "[Voltis][Logging] EnvProcessor skipped attaching extra.env: global config is not available yet.",
                error
            );
        }

        return record;
    }
}

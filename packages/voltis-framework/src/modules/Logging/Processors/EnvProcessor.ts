import { config } from "@voltis/modules/Config/Helpers/config";
import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Attaches `extra.env` with the current `app.environment` value.
 *
 * Reads from the global config repository at log time so changes from
 * `config.set('app.environment', ...)` (rare, but supported) propagate
 * immediately. If the config repository is not yet bootstrapped (e.g. a log
 * call escapes between bootstrap phases) the lookup is silently skipped.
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
        catch
        {
        }

        return record;
    }
}

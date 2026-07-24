/**
 * Thrown at boot when a present `app.shutdown.*` timeout value is
 * malformed. Absent keys are fine (framework defaults apply); a value that
 * IS supplied must be an integer count of milliseconds the shutdown
 * sequence can actually honour — mirroring `InvalidHeartbeatIntervalError`
 * for the `http.streaming` block.
 */
export class InvalidShutdownTimeoutError extends Error
{
    public static readonly displayName: string = "InvalidShutdownTimeoutError";

    public constructor(configKey: string, receivedValue: unknown, requirement: string)
    {
        super(
            `'${configKey}' must be ${requirement}; received ${String(receivedValue)}. ` +
            `Fix the value in config/app.ts (or the APP_SHUTDOWN_* env var backing it).`
        );
        this.name = "InvalidShutdownTimeoutError";
    }
}

/**
 * Thrown at boot when the `app.shutdown` block — or a present timeout
 * value inside it — is malformed. An absent or null block and absent keys
 * are fine (framework defaults apply); anything that IS supplied must be
 * the documented shape: an object whose timeouts are integer counts of
 * milliseconds the shutdown sequence can actually honour — mirroring
 * `InvalidHeartbeatIntervalError` for the `http.streaming` block.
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

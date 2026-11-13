/**
 * Raised by the Logging module when configuration or invariants are violated.
 *
 * All non-recoverable logger problems use this type so userland can `catch`
 * a single class to handle every Logger-related failure (config validation,
 * reserved channel collisions, transport construction errors).
 */
export class LoggerError extends Error
{
    public constructor(message: string, options?: ErrorOptions)
    {
        super(message, options);
        this.name = "LoggerError";
    }
}

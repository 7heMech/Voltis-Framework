import { HashingError } from "#voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown by the Argon2id calibrator when it cannot find parameters
 * that hit the configured `targetMs` within the configured
 * `maxMemoryMb` ceiling.
 *
 * This is a real signal: the host can't safely hash at the requested
 * intensity. Three responses are sensible, depending on the deployment:
 *
 *   1. Raise `maxMemoryMb` — if the host has the memory available.
 *   2. Lower `targetMs` — if the deployment cannot afford the work.
 *   3. Disable calibration and use the static `memoryCost` / `timeCost`
 *      from config directly (the framework defaults are OWASP-aligned
 *      and safe on any reasonable host).
 *
 * The boot hook lets this error propagate rather than swallowing it,
 * because calibration was explicitly opted into by the caller — a
 * silent failure would defeat the purpose of opting in.
 */
export class CalibrationFailedError extends HashingError
{
    public static override readonly displayName: string = "CalibrationFailedError";

    public override readonly code = "hashing-calibration-failed" as const;
    public readonly targetMs: number;
    public readonly maxMemoryMb: number;

    public constructor(targetMs: number, maxMemoryMb: number, options?: { cause?: unknown })
    {
        super(
            `Argon2id calibration could not converge on parameters hitting ` +
            `~${targetMs}ms within ${maxMemoryMb} MiB. ` +
            `Either raise 'hashing.argon2id.calibrate.maxMemoryMb', lower ` +
            `'hashing.argon2id.calibrate.targetMs', or disable calibration ` +
            `and rely on the static memoryCost/timeCost defaults.`,
            options
        );
        this.name = "CalibrationFailedError";
        this.targetMs = targetMs;
        this.maxMemoryMb = maxMemoryMb;
    }
}

import { CalibrationFailedError } from "#voltis/modules/Hashing/Errors/CalibrationFailedError";
import { Argon2idDriver } from "#voltis/modules/Hashing/Drivers/Argon2idDriver";
import type { CalibrationConfig } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import type { Argon2idHashInfo } from "#voltis/modules/Hashing/Types/HashInfo";

/**
 * Tunes the Argon2id driver's parameters to hit a target per-hash
 * duration on the running host. The motivation: shipping a single
 * static `memoryCost` / `timeCost` either underspends modern
 * hardware (weakening hashes on fast hosts) or overspends weak
 * hardware (impractical login latency on small VPSes). Calibration
 * fixes that by benchmarking once at boot.
 *
 * Strategy: an iterative scaling loop. At each step we measure how
 * long a sample hash takes under the driver's current parameters,
 * compute the ratio against `targetMs`, and rescale `memoryCost`
 * first (memory cost is the primary defence against GPU/ASIC
 * attacks). When memory bumps up against `maxMemoryMb`, additional
 * scaling moves to `timeCost`. The loop stops as soon as the
 * measured duration falls inside the target ± 15% window, or after
 * a small number of iterations — eight is enough for the search to
 * converge in practice on every host class the framework supports.
 *
 * If the loop exhausts iterations without converging within the
 * memory budget, `CalibrationFailedError` is thrown so the host
 * never silently ships under-cost hashes. The boot hook
 * propagates the error rather than swallowing it because
 * calibration was an explicit opt-in — a silent fallback would
 * defeat the purpose.
 */
export class Calibrator
{
    public static readonly displayName: string = "Calibrator";

    private static readonly TOLERANCE_RATIO       = 0.15;
    private static readonly MAX_ITERATIONS        = 8;
    private static readonly SAMPLE_RUNS_PER_PROBE = 2;
    private static readonly MINIMUM_MEMORY_KIB    = 19 * 1024;  // 19 MiB floor — matches the OWASP recommended m=19456, t=2, p=1 tuple.
    private static readonly ARGON2ID_VERSION      = 19;         // Current Argon2 spec version.

    public static async calibrate(driver: Argon2idDriver, options: CalibrationConfig): Promise<Argon2idHashInfo>
    {
        const memoryCeilingKib = options.maxMemoryMb * 1024;

        // Preflight: refuse to calibrate when the configured memory
        // ceiling is below the OWASP-aligned safety floor. Without
        // this check the loop would silently push `timeCost` to
        // astronomical values trying to reach `targetMs` purely via
        // CPU work — producing parameters that miss the security
        // intent of the budget entirely (the whole point of Argon2id
        // is the memory cost; a memory-starved hash is the cheaper
        // attack target). Fail loud at the start so the operator can
        // either raise the ceiling or disable calibration outright.
        if (memoryCeilingKib < this.MINIMUM_MEMORY_KIB)
        {
            throw new CalibrationFailedError(options.targetMs, options.maxMemoryMb);
        }

        const lowerBoundMs     = options.targetMs * (1 - this.TOLERANCE_RATIO);
        const upperBoundMs     = options.targetMs * (1 + this.TOLERANCE_RATIO);

        let memoryCost = driver.memoryCost;
        let timeCost = driver.timeCost;

        for (let iteration = 0; iteration < this.MAX_ITERATIONS; iteration++)
        {
            const elapsedMs = await this.probe(driver);

            if (elapsedMs >= lowerBoundMs && elapsedMs <= upperBoundMs)
            {
                return {
                    algorithm: HashAlgorithm.Argon2id,
                    version: this.ARGON2ID_VERSION,
                    memoryCost,
                    timeCost,
                    parallelisation: driver.parallelisation,
                };
            }

            const scaleFactor = options.targetMs / elapsedMs;

            if (scaleFactor > 1.0)
            {
                // Too fast — increase work. Prefer memory scaling
                // first; fall back to time when memory hits the
                // ceiling.
                const scaledMemory = Math.min(
                    Math.floor(memoryCost * scaleFactor),
                    memoryCeilingKib
                );

                if (scaledMemory > memoryCost)
                {
                    const memoryGain = scaledMemory / memoryCost;
                    memoryCost = scaledMemory;
                    const residualScale = scaleFactor / memoryGain;
                    if (residualScale > 1.05)
                    {
                        timeCost = Math.max(1, Math.round(timeCost * residualScale));
                    }
                }
                else
                {
                    // Memory at ceiling — scale time only.
                    timeCost = Math.max(1, Math.round(timeCost * scaleFactor));
                }
            }
            else
            {
                // Too slow — reduce work. Mirrors the too-fast branch:
                // memory is the primary lever; when memory clamps at
                // the OWASP-recommended 19 MiB floor (or the floor
                // stops it from reducing by the full `scaleFactor`),
                // scale `timeCost` down for the residual factor too.
                //
                // Without the residual-time step, the loop would spin
                // on `(19 MiB, unchanged-t)` on hosts that can't reach
                // `targetMs` at the configured starting `timeCost`,
                // and falsely throw `CalibrationFailedError` even
                // though `(19 MiB, t=1)` — the documented floor — is
                // reachable.
                const scaledMemory = Math.max(this.MINIMUM_MEMORY_KIB, Math.floor(memoryCost * scaleFactor));

                if (scaledMemory < memoryCost)
                {
                    const memoryReduction = scaledMemory / memoryCost;
                    memoryCost = scaledMemory;
                    const residualScale = scaleFactor / memoryReduction;
                    if (residualScale < 0.95)
                    {
                        timeCost = Math.max(1, Math.round(timeCost * residualScale));
                    }
                }
                else
                {
                    // Memory already at the floor — scale time only.
                    timeCost = Math.max(1, Math.round(timeCost * scaleFactor));
                }
            }

            driver.updateCalibratedParameters({ memoryCost, timeCost });
        }

        // Exhausted iterations without convergence. Surface the
        // failure rather than shipping params that miss the target.
        throw new CalibrationFailedError(options.targetMs, options.maxMemoryMb);
    }

    /**
     * Probe the driver's current parameters by running a couple of
     * sample hashes and returning the minimum measured duration. The
     * minimum (rather than the mean) is robust against system noise
     * — GC pauses, scheduler slop, transient I/O. Lower is closer to
     * the steady-state cost the framework cares about.
     *
     * Sample is exactly 64 bytes to match the size of
     * the HMAC-SHA512 output `HashManager` hands a driver — calibrated
     * parameters therefore reflect the same per-hash cost the manager
     * pays in production whether or not the pepper is enabled.
     */
    private static async probe(driver: Argon2idDriver): Promise<number>
    {
        const sample = Buffer.from("voltis-hashing-calibration-sample-buffer-padding-up-to-exactly-64-bytes!!", "utf8").subarray(0, 64);

        let bestMs = Number.POSITIVE_INFINITY;
        for (let run = 0; run < this.SAMPLE_RUNS_PER_PROBE; run++)
        {
            const startTime = performance.now();
            await driver.make(sample);
            const elapsed = performance.now() - startTime;
            if (elapsed < bestMs)
            {
                bestMs = elapsed;
            }
        }
        return bestMs;
    }
}

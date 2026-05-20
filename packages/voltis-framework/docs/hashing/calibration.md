# Argon2id calibration

A static `memoryCost` and `timeCost` either underspends modern hardware (weakening hashes on fast hosts) or overspends weak hardware (impractical login latency on small VPSes). Voltis ships an opt-in **per-host calibration** loop that benchmarks Argon2id at boot and picks parameters that hit a target per-hash duration.

Calibration is **off by default** — the static config defaults are OWASP-aligned and produce deterministic boots, which matters in serverless and CI. Opt in when you control the runtime host class.

---

## Enabling

```typescript
// config/hashing.ts
argon2id: {
    memoryCost: 65536,
    timeCost: 3,
    calibrate: {
        enabled: env<boolean>('APP_HASH_CALIBRATE', false),
        targetMs: 200,
        maxMemoryMb: 64,
    },
},
```

Then set `APP_HASH_CALIBRATE=true` in the environment. On boot, the framework runs the calibrator against the live Argon2id driver, replaces its `memoryCost` / `timeCost` in place, and logs the result:

```
2026-05-19T08:36:03.638Z [Voltis] […] INFO  Argon2id calibrated: m=131072, t=4, p=1 (target ~200ms, cap 64 MiB)
```

Subsequent `Hash.make` calls use the calibrated parameters — no further wiring required.

---

## When to enable

| Situation                                                | Calibrate? |
| -------------------------------------------------------- | ---------- |
| Bare-metal or VM host with consistent CPU class          | **Yes**    |
| Container deployment with stable resource limits         | **Yes**    |
| Serverless (Lambda, Cloud Run, Fly Machines)             | No — cold-start cost; host class varies between invocations |
| CI / test environments                                   | No — deterministic boots matter more than tuned params |
| Local development                                        | Optional — the boot delay is annoying for fast iteration |

For environments that opt out, the static `memoryCost` / `timeCost` in the config are the safe baseline. They're OWASP-aligned and will produce strong hashes on any reasonable host.

---

## Manual invocation

`Hash.calibrate(options?)` can also be called by hand — useful for warm-up scripts that run outside the request path, or to re-tune after a host migration:

```typescript
import { Hash } from 'voltis/hashing';

const info = await Hash.calibrate({ targetMs: 250, maxMemoryMb: 96 });
console.log(`Tuned to m=${info.memoryCost} t=${info.timeCost}`);
```

Returns an `Argon2idHashInfo` with the post-calibration parameters. The driver instance is mutated in place — same effect as the boot-time path.

`Hash.calibrate(options?)` defaults to `targetMs: 200` and `maxMemoryMb: 64` when called without arguments.

---

## How the loop converges

`Calibrator.calibrate()` runs an iterative scaling loop, up to 8 iterations:

1. **Probe** — run two sample Argon2id hashes at the driver's current parameters; take the minimum elapsed time. (Minimum rather than mean is robust against GC pauses and scheduler slop.)
2. **In-window check** — if the measured time is within `targetMs ± 15%`, return success with the current parameters.
3. **Scale** — compute `scaleFactor = targetMs / elapsed`:
   - **Scale up** (`scaleFactor > 1`, hash too fast): multiply `memoryCost` by the factor, capped at `maxMemoryMb`. If memory hits the ceiling, scale `timeCost` for the remaining factor.
   - **Scale down** (`scaleFactor < 1`, hash too slow): reduce `memoryCost`, never below the OWASP-recommended 19 MiB floor. If memory clamps at the floor, `timeCost` is scaled down for the residual factor.
4. **Mutate the driver** via `updateCalibratedParameters` so the next probe uses the new params.
5. After 8 iterations without convergence, throw `CalibrationFailedError`.

The 8-iteration cap is generous enough that any realistic host converges in 2–4 iterations. The probe cost is the only meaningful runtime expense; total calibration adds 2–5 seconds to boot on a typical host.

---

## Failure mode — `CalibrationFailedError`

Two scenarios produce this error:

### Budget below the OWASP safety floor

```typescript
calibrate: {
    enabled: true,
    targetMs: 200,
    maxMemoryMb: 16,  // ← below the 19 MiB floor
},
```

The calibrator refuses to start if `maxMemoryMb * 1024 < MINIMUM_MEMORY_KIB` (19 MiB — matches the OWASP recommended Argon2id tuple `m=19456, t=2, p=1`). Without this preflight check, the loop would silently push `timeCost` to enormous values trying to reach `targetMs` purely via CPU work — producing parameters that miss the security intent of the budget entirely (Argon2id's whole defence is memory cost; a memory-starved hash is the cheaper attack target).

### Iteration budget exhausted

If 8 iterations of the loop pass without falling inside the tolerance window, the calibrator gives up rather than ship parameters that miss the target. This is rare on real hosts — typically a sign of an unusually noisy benchmark environment or a host class far outside the assumed range.

### The error is actionable

```typescript
try
{
    await Hash.calibrate({ targetMs: 5000, maxMemoryMb: 1 });
}
catch (error)
{
    if (error instanceof CalibrationFailedError)
    {
        console.error(`Calibration failed targeting ${error.targetMs}ms within ${error.maxMemoryMb} MiB`);
        // Either raise maxMemoryMb, lower targetMs, or disable calibration.
    }
}
```

The framework module's `boot()` hook **propagates the error** rather than swallowing it — calibration was explicitly opted into, so silent failure would defeat the purpose. A failed calibration becomes a fatal boot error, surfaced through the same path as `HashingConfigMissingError`.

---

## Calibration and pepper interplay

The calibrator uses a 32-byte fixed sample buffer as its probe input — chosen specifically because it's the same size as the HMAC-SHA256 output the [pepper](./pepper.md) layer produces. Calibrated parameters therefore reflect the steady-state cost of `Hash.make` regardless of whether the pepper is enabled.

---

## What is **not** calibrated

Only the Argon2id driver is calibratable. bcrypt's `cost`, scrypt's `cost`/`blockSize`/`parallelisation`, and PBKDF2's `iterations` are all configured statically and not re-tuned at boot. The reasoning:

- **bcrypt** — cost factor is a single integer over a small range; "the right value" is well-known per host class and easy to set manually.
- **scrypt** / **PBKDF2** — typically chosen for compliance reasons where the parameters are spelled out in a standard (RFC 7914, NIST SP 800-132). Auto-tuning against a `targetMs` would defeat the point.

If you switch the default driver to one of those three, calibration becomes a no-op at boot (the `enabled` flag still under Argon2id config is ignored when the default isn't Argon2id-related; `Hash.calibrate()` still runs against the Argon2id driver explicitly because that's the only one that benefits from it).

import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { BcryptDriver } from "@voltis/modules/Hashing/Drivers/BcryptDriver";
import type { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { Pbkdf2Driver } from "@voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import { ScryptDriver } from "@voltis/modules/Hashing/Drivers/ScryptDriver";
import { HashingConfigMissingError } from "@voltis/modules/Hashing/Errors/HashingConfigMissingError";
import { MinimumWorkFactorEnforcer } from "@voltis/modules/Hashing/Internal/MinimumWorkFactorEnforcer";
import { getGlobalHashManager, setGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import { HashManager } from "@voltis/modules/Hashing/HashManager";
import type { HashingConfigShape } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Config keys this module reads at boot. Each is `getOrFail`-backed
 * (no framework-side default) so a missing key surfaces immediately
 * with `HashingConfigMissingError` rather than later as opaque
 * `undefined`-traversal failures from inside a driver constructor.
 *
 * The list intentionally targets the *driver-level* keys rather than
 * each leaf — once `hashing.argon2id` is present and typed, the
 * Argon2idDriver constructor reads `memoryCost` / `timeCost` /
 * `parallelisation` from it under the typed shape, and any leaf-level
 * misconfiguration shows up as a clear TypeScript error in
 * `config/hashing.ts`.
 */
const REQUIRED_HASHING_CONFIG_KEYS: readonly string[] = [
    "hashing.default",
    "hashing.pepper",
    "hashing.argon2id",
    "hashing.bcrypt",
    "hashing.scrypt",
    "hashing.pbkdf2",
    "hashing.legacyWarnings",
];

/**
 * Wires the Hashing module into the framework:
 *
 *   - `register()`         constructs the four drivers, builds the
 *                          singleton `HashManager`, publishes it to
 *                          the global accessor (so the static `Hash`
 *                          facade can read it without container
 *                          round-trips), and registers it on the
 *                          container under the type name `'HashManager'`
 *                          so userland can constructor-inject it.
 *
 *   - `boot()`             optionally runs Argon2id calibration when
 *                          the userland config opts in via
 *                          `hashing.argon2id.calibrate.enabled = true`.
 *                          Default is off — the static config-pinned
 *                          parameters are the OWASP-aligned baseline
 *                          and produce deterministic boots.
 *
 * Position in `FrameworkModules.ts`: registered after
 * `LoggingFrameworkModule` so `boot()` can use `log().channel("Hashing").info(...)`
 * to surface calibration results. No dependency on Validation or
 * DateTime — the module is fully self-contained beyond the Logger
 * touchpoint.
 */
export class HashingFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "HashingFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_HASHING_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new HashingConfigMissingError(requiredKey);
            }
        }

        const hashingConfig = config.getOrFail<HashingConfigShape>("hashing");

        // Enforce work-factor minimums BEFORE driver construction so a
        // misconfigured iteration count / rounds value / scrypt cost
        // surfaces as a clear boot error pointing at the offending
        // `config/hashing.ts` key, not as the first hash being silently
        // weak. Matches the fail-fast posture of the presence check
        // above. See `MinimumWorkFactorEnforcer` for the floors and
        // their justification.
        MinimumWorkFactorEnforcer.enforce(
            hashingConfig.pbkdf2,
            hashingConfig.bcrypt,
            hashingConfig.scrypt,
        );

        const drivers: Readonly<Record<HashAlgorithm, HashDriver>> = {
            [HashAlgorithm.Argon2id]: new Argon2idDriver(hashingConfig.argon2id),
            [HashAlgorithm.Bcrypt]:   new BcryptDriver(hashingConfig.bcrypt),
            [HashAlgorithm.Scrypt]:   new ScryptDriver(hashingConfig.scrypt),
            [HashAlgorithm.Pbkdf2]:   new Pbkdf2Driver(hashingConfig.pbkdf2),
        };

        const manager = new HashManager(hashingConfig, drivers);

        // Publish on the global accessor first so any subsequent
        // module's register/boot hook can call Hash.* without a
        // container round-trip.
        setGlobalHashManager(manager);

        // We hand `registerFrameworkSingleton` the already-built
        // manager; the container only uses HashManager as a lookup
        // token and never calls `new HashManager(...)` itself. The
        // `as unknown as ServiceConstructor<HashManager>` cast
        // bridges the strict variance on the constructor signature
        // — same trick LoggingFrameworkModule uses for Logger.
        container.registerFrameworkSingleton(
            HashManager as unknown as ServiceConstructor<HashManager>,
            manager,
            "HashManager"
        );
    }

    public override async boot(_container: ServiceContainer): Promise<void>
    {
        const hashingConfig = config.getOrFail<HashingConfigShape>("hashing");
        const calibrationOptions = hashingConfig.argon2id.calibrate;

        // Three short-circuits, any of which skips calibration:
        //   1. No calibrate block in config — opt-out by absence.
        //   2. Block present but `enabled: false` — opt-out explicit.
        //   3. Default driver is not Argon2id — calibration only
        //      tunes Argon2id parameters, so running it on a
        //      deployment whose hot path is bcrypt / scrypt / pbkdf2
        //      would burn ~200ms of boot time mutating a driver that
        //      never produces a hash, log a misleading "Argon2id
        //      calibrated..." line, and (worst case) fail boot with
        //      CalibrationFailedError on a host whose memory budget
        //      is fine for the actually-used driver but tight for
        //      Argon2id. Matches the `docs/hashing/calibration.md`
        //      contract that says calibration is a no-op when the
        //      default isn't Argon2id.
        if (
            calibrationOptions === undefined
            || calibrationOptions.enabled === false
            || hashingConfig.default !== HashAlgorithm.Argon2id
        )
        {
            return;
        }

        // The manager was bound on the global accessor in register(),
        // so the bound instance is guaranteed live here. Reach it
        // directly rather than re-resolving from the container —
        // saves a roundtrip and keeps the bootstrap surface tight.
        const info = await getGlobalHashManager().calibrate({
            targetMs: calibrationOptions.targetMs,
            maxMemoryMb: calibrationOptions.maxMemoryMb,
        });

        log().channel("Hashing").info(
            `Argon2id calibrated: m=${info.memoryCost}, t=${info.timeCost}, p=${info.parallelisation} ` +
            `(target ~${calibrationOptions.targetMs}ms, cap ${calibrationOptions.maxMemoryMb} MiB)`
        );
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — nothing held to release.
    }
}

import { InvalidUnhandledRejectionPolicyError } from "#voltis/modules/System/Config/InvalidUnhandledRejectionPolicyError";
import { UnhandledRejectionPolicy } from "#voltis/modules/System/Enums/UnhandledRejectionPolicy";

/**
 * Resolves the optional `app.unhandledRejections` setting of
 * `config/app.ts`, failing the boot on a value that names no policy.
 * Stateless: `Application.boot()` hands it the raw value off the config
 * tree.
 */
export class UnhandledRejectionPolicyResolver
{
    public static readonly displayName: string = "UnhandledRejectionPolicyResolver";

    /**
     * The policy when the setting is absent, and for an application that
     * has not booted. An unhandled rejection ends at a clean point, as an
     * error a kernel catches does, so the process continues.
     */
    public static readonly DEFAULT_POLICY: UnhandledRejectionPolicy = UnhandledRejectionPolicy.Log;

    public static resolve(configuredValue: unknown): UnhandledRejectionPolicy
    {
        if (configuredValue === undefined)
        {
            return UnhandledRejectionPolicyResolver.DEFAULT_POLICY;
        }

        if (configuredValue === UnhandledRejectionPolicy.Log || configuredValue === UnhandledRejectionPolicy.Exit)
        {
            return configuredValue;
        }

        throw new InvalidUnhandledRejectionPolicyError(configuredValue);
    }
}

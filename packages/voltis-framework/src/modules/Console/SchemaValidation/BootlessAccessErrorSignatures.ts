import { ConfigNotBootstrappedError } from "#voltis/modules/Config/ConfigNotBootstrappedError";
import { EnvAccessError } from "#voltis/modules/Config/EnvAccessError";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";

/**
 * Recognises the errors a module-scope read of runtime state throws
 * when nothing is booted — the bootless tier's signature: a facade
 * read from an unbound slot, `env()` outside the config-loading
 * phase, and a `config()` or `env()` read before the Config module
 * bootstrapped. Every one is a typed class, so the match is by
 * class and never by message text.
 */
export class BootlessAccessErrorSignatures
{
    public static readonly displayName: string = "BootlessAccessErrorSignatures";

    public static needsApplication(error: unknown): boolean
    {
        return error instanceof GlobalServiceNotBoundError
            || error instanceof EnvAccessError
            || error instanceof ConfigNotBootstrappedError;
    }
}

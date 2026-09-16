import { EnvAccessError } from "@voltis/modules/Config/EnvAccessError";
import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";

/**
 * Recognises the errors a module-scope read of runtime state throws
 * when nothing is booted — the bootless tier's signature. Two are
 * typed classes. The config and env accessors throw a plain `Error`
 * for a read before bootstrap, so those two are matched by the fixed
 * opening of the message each accessor writes; that text is owned by
 * `Config/GlobalConfigAccessor.ts`, and this is its one consumer.
 */
export class BootlessAccessErrorSignatures
{
    private static readonly ACCESSOR_MESSAGE_PREFIXES: readonly string[] = [
        "config() was called before the Config module finished bootstrapping",
        "env() was called before environment schema validation completed",
    ];

    public static needsApplication(error: unknown): boolean
    {
        if (error instanceof GlobalServiceNotBoundError || error instanceof EnvAccessError)
        {
            return true;
        }

        return error instanceof Error
            && BootlessAccessErrorSignatures.ACCESSOR_MESSAGE_PREFIXES.some((prefix) => error.message.startsWith(prefix));
    }
}

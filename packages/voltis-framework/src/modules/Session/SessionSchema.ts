import { SessionSchemaError } from "@voltis/modules/Session/Errors/SessionSchemaError";
import { FormerSessionKey } from "@voltis/modules/Session/FormerSessionKey";
import { FormerSessionValueDeclaration } from "@voltis/modules/Session/Schema/FormerSessionValueDeclaration";
import { SessionValueDeclaration } from "@voltis/modules/Session/Schema/SessionValueDeclaration";
import { SessionKey } from "@voltis/modules/Session/SessionKey";
import type { SessionSchemaEntries, SessionSchemaKeys } from "@voltis/modules/Session/Types/SessionSchemaEntries";

/**
 * Declares the values a module keeps in the session, and hands back the
 * typed keys they are read and written through:
 *
 *     export const CartSession = SessionSchema.define("cart", {
 *         items: SessionSchema.value<readonly CartItem[]>(),
 *         coupon: SessionSchema.value<string>(),
 *     });
 *
 *     context.session.put(CartSession.coupon, "SPRING");
 *
 * A value is stored under its namespace and its entry's name, joined by a
 * dot (`cart.items`), so two modules' values never meet as long as their
 * namespaces differ. Nothing checks that they do: two schemas declared
 * with one namespace share its keys.
 *
 * A stored key outlives a deploy, so it is written out here and never
 * derived from a class or a file. When a value's shape changes, give the
 * entry a new stored name with `storedAs`, and declare the old one with
 * `former()` to read what older sessions still hold.
 */
export class SessionSchema
{
    public static readonly displayName: string = "SessionSchema";

    /** Lowercase, so a namespace reads the same wherever it is written. */
    private static readonly NAMESPACE_PATTERN: RegExp = /^[a-z][a-z0-9_]*$/u;

    /**
     * A plain name. It cannot hold a dot, which joins it to its namespace,
     * nor start with the `$` that marks the framework's own keys.
     */
    private static readonly STORED_NAME_PATTERN: RegExp = /^[A-Za-z][A-Za-z0-9_]*$/u;

    public static define<Entries extends SessionSchemaEntries>(namespace: string, entries: Entries): SessionSchemaKeys<Entries>
    {
        if (typeof namespace !== "string" || SessionSchema.NAMESPACE_PATTERN.test(namespace) === false)
        {
            throw new SessionSchemaError(
                String(namespace),
                "its namespace must be lowercase letters, digits and underscores, starting with a letter."
            );
        }

        const keys: Record<string, SessionKey<unknown> | FormerSessionKey<unknown>> = {};
        const entryNamesByStoredKey = new Map<string, string>();

        for (const [entryName, declaration] of Object.entries(entries))
        {
            const storedName = declaration.kind === "former" ? declaration.storedName : declaration.storedAs ?? entryName;

            if (typeof storedName !== "string" || SessionSchema.STORED_NAME_PATTERN.test(storedName) === false)
            {
                throw new SessionSchemaError(
                    namespace,
                    `the entry '${entryName}' would be stored under a name that is not letters, digits and underscores, ` +
                    "starting with a letter."
                );
            }

            const storedKey = `${namespace}.${storedName}`;
            const earlierEntryName = entryNamesByStoredKey.get(storedKey);

            if (earlierEntryName !== undefined)
            {
                throw new SessionSchemaError(
                    namespace,
                    `the entries '${earlierEntryName}' and '${entryName}' would both be stored under '${storedKey}'.`
                );
            }

            entryNamesByStoredKey.set(storedKey, entryName);
            keys[entryName] = declaration.kind === "former" ? new FormerSessionKey(storedKey) : new SessionKey(storedKey);
        }

        // The loop builds one key per entry, of the kind its declaration
        // asks for, which is what the mapped type says entry by entry.
        return Object.freeze(keys) as SessionSchemaKeys<Entries>;
    }

    /**
     * A value of `ValueType`, stored under the entry's own name, or under
     * `storedAs` when one is given.
     */
    public static value<ValueType>(options?: { readonly storedAs?: string }): SessionValueDeclaration<ValueType>
    {
        return new SessionValueDeclaration<ValueType>(options?.storedAs ?? null);
    }

    /**
     * The name a value used to be stored under, with the type it had. Its
     * key can be read and removed, and never written.
     */
    public static former<ValueType>(storedName: string): FormerSessionValueDeclaration<ValueType>
    {
        return new FormerSessionValueDeclaration<ValueType>(storedName);
    }
}

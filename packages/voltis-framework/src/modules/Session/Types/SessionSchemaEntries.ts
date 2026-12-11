import type { FormerSessionKey } from "#voltis/modules/Session/FormerSessionKey";
import type { FormerSessionValueDeclaration } from "#voltis/modules/Session/Schema/FormerSessionValueDeclaration";
import type { SessionValueDeclaration } from "#voltis/modules/Session/Schema/SessionValueDeclaration";
import type { SessionKey } from "#voltis/modules/Session/SessionKey";

/** What `SessionSchema.define()` is given: each entry's name with its declaration. */
export type SessionSchemaEntries = Readonly<Record<
    string,
    SessionValueDeclaration<unknown> | FormerSessionValueDeclaration<unknown>
>>;

/**
 * What `SessionSchema.define()` hands back: a key under each entry's
 * name, a `SessionKey` for a value and a `FormerSessionKey` for a former
 * name, each carrying its entry's value type.
 */
export type SessionSchemaKeys<Entries extends SessionSchemaEntries> = {
    readonly [EntryName in keyof Entries]:
        Entries[EntryName] extends SessionValueDeclaration<infer ValueType> ? SessionKey<ValueType>
            : Entries[EntryName] extends FormerSessionValueDeclaration<infer FormerValueType> ? FormerSessionKey<FormerValueType>
                : never;
};

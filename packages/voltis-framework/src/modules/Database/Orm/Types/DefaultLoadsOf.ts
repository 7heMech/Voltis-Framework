import type { HandleLoads } from "#voltis/modules/Database/Orm/Types/HandleLoads";

/**
 * The loads a repository's `defaultWith` asks for on every read, read
 * structurally from the repository's own type, or none when it lists
 * no defaults.
 */
export type DefaultLoadsOf<Repository> = Repository extends { readonly defaultWith: infer Defaults extends readonly unknown[] }
    ? HandleLoads<Defaults>
    : unknown;

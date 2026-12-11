import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/**
 * Rewrites the fields of a `ColumnState` that a patch names and keeps
 * the rest — how `.nullable()`, `.default()`, `.primaryKey()` and the
 * declared decodes narrow a declaration one modifier at a time.
 */
export type Override<State extends ColumnState, Patch extends Partial<ColumnState>> = {
    readonly type: Patch extends { readonly type: infer Type } ? Type : State["type"];
    readonly nullable: Patch extends { readonly nullable: infer Flag extends boolean } ? Flag : State["nullable"];
    readonly hasDefault: Patch extends { readonly hasDefault: infer Flag extends boolean } ? Flag : State["hasDefault"];
    readonly primary: Patch extends { readonly primary: infer Flag extends boolean } ? Flag : State["primary"];
    readonly generated: Patch extends { readonly generated: infer Flag extends boolean } ? Flag : State["generated"];
};

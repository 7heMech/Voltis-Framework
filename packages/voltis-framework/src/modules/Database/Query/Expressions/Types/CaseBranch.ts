import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";

/** What a `case` branch's value contributes to the result: an expression's own type, a plain value itself. */
export type BranchType<Branch> = Branch extends { readonly $type: infer Type } ? Type : Branch;

/** The aliases a branch value references — none for a plain value. */
export type BranchRefs<Branch> = Branch extends { readonly $refs: infer Refs extends string } ? Refs : never;

/** The family a branch value carries — opaque for a plain value. */
export type BranchFamily<Branch> = Branch extends { readonly $family: infer Family extends ColumnFamily } ? Family : "opaque";

/** The family a `case` settles on: the first expression branch's; a plain-value branch leaves it open for a later branch to fix. */
export type CaseFamily<Current extends ColumnFamily, Branch> = Current extends "opaque" ? BranchFamily<Branch> : Current;

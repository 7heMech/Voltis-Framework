/**
 * The columns a commit writes itself rather than reading them off the
 * object, each by property name, or `null` when none is declared: the
 * version a table with the `versionColumn` option moves on every
 * UPDATE, with the repository whose objects the binding writes, which a
 * refusal names; the creation and update times a table with the
 * `timestamps` option stamps; and the column whose value retires a row
 * of a table with the `softDeletes` option, which a removal sets and a
 * restore clears.
 */
export type ManagedColumns = {
    readonly version: { readonly columnPropertyName: string; readonly repositoryName: string } | null;
    readonly createdAt: string | null;
    readonly updatedAt: string | null;
    readonly softDelete: string | null;
};

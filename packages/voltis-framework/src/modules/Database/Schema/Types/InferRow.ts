/** The select shape of a table reference: `InferRow<typeof users>`. */
export type InferRow<TableType extends { readonly $row: object }> = TableType["$row"];

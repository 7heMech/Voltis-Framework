/** The insert shape of a table reference: `InferInsert<typeof users>`. */
export type InferInsert<TableType extends { readonly $insert: object }> = TableType["$insert"];

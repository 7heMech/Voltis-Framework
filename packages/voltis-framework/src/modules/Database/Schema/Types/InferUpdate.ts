/** The update shape of a table reference: `InferUpdate<typeof users>`. */
export type InferUpdate<TableType extends { readonly $update: object }> = TableType["$update"];

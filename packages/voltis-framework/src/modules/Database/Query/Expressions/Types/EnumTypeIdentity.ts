/** A Postgres enum type's name, schema-qualified when declared under one — what every bound value casts to. */
export type EnumTypeIdentity = {
    readonly typeName: string;
    readonly schemaName: string | null;
};

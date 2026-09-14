/** Where a column reference lives: its table's alias, the property it is declared under, and its SQL column name. */
export type ColumnIdentity<Alias extends string, Name extends string> = {
    readonly tableAlias: Alias;
    readonly propertyName: Name;
    readonly columnName: string;
};

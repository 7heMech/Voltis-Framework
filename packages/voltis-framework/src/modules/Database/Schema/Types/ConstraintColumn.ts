/**
 * One column of a constraint or index, as the table resolved it: the
 * property it is declared under and its SQL column name.
 */
export type ConstraintColumn = {
    readonly propertyName: string;
    readonly columnName: string;
};

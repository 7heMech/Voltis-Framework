/**
 * Every column builder's starting state: the cell type, not nullable,
 * no default, not primary, not generated — the strict starting point,
 * with `.nullable()` and friends opting in one field at a time.
 */
export type Fresh<Type> = {
    readonly type: Type;
    readonly nullable: false;
    readonly hasDefault: false;
    readonly primary: false;
    readonly generated: false;
};

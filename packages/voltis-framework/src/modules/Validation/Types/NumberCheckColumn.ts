/**
 * A column a number field's `.unique()` / `.exists()` can check: an
 * integer column — `smallint()`, `integer()`, `serial()`, or an int8
 * read as a number (`bigint().asNumber()`, which `idPrimaryKey()` and
 * `foreignId()` declare). Floats and `numeric` are left out: their
 * equality is not the integer equality a key check means.
 */
export type NumberCheckColumn = {
    readonly $table: string;
    readonly $column: string;
    readonly $state: { readonly type: number };
    readonly $family: "numeric";
    readonly $sqlType: "int2" | "int4" | "serial" | "int8" | "bigserial";
};

import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * The one naming site for indexes and constraints: Postgres's own
 * convention — `<table>_pkey`, `<table>_<columns>_key`,
 * `<table>_<labels>_idx`, `<table>_<columns>_fkey` — so a declared
 * name and the name the server would have chosen agree, and the
 * 63-byte identifier limit, measured in UTF-8 bytes (never `.length`,
 * which counts UTF-16 code units). A name over the limit is refused
 * rather than truncated: Postgres would silently shorten it, and a
 * second declaration truncating to the same prefix would collide.
 */
export class ConstraintNameFactory
{
    private static readonly IDENTIFIER_BYTE_LIMIT: number = 63;
    private static readonly encoder: TextEncoder = new TextEncoder();

    public static primaryKey(tableName: string): string
    {
        const name = `${tableName}_pkey`;

        ConstraintNameFactory.requireGeneratedWithinLimit("primary key", name, "shorten the table name", tableName);

        return name;
    }

    public static unique(tableName: string, columnNames: readonly string[]): string
    {
        return ConstraintNameFactory.generated("unique constraint", `${tableName}_${columnNames.join("_")}_key`, tableName);
    }

    public static index(tableName: string, labels: readonly string[]): string
    {
        return ConstraintNameFactory.generated("index", `${tableName}_${labels.join("_")}_idx`, tableName);
    }

    public static foreignKey(tableName: string, columnNames: readonly string[]): string
    {
        return ConstraintNameFactory.generated("foreign key", `${tableName}_${columnNames.join("_")}_fkey`, tableName);
    }

    /** What an index item contributes to a generated name: a column's name, a function's name, `expr` for anything else — Postgres's own labelling. */
    public static indexLabel(expression: ExpressionNode): string
    {
        if (expression.kind === "column")
        {
            return expression.column;
        }

        if (expression.kind === "function")
        {
            return expression.name;
        }

        return "expr";
    }

    /**
     * An explicit `.name(...)` or `check(name, …)`: within the limit, or
     * refused with advice to shorten it. The refusal names the table the
     * declaration belongs to, since a bare name says nothing about where
     * it was written.
     */
    public static requireExplicitWithinLimit(kind: string, name: string, tableName: string): string
    {
        const byteLength = ConstraintNameFactory.byteLengthOf(name);

        if (byteLength > ConstraintNameFactory.IDENTIFIER_BYTE_LIMIT)
        {
            throw new SchemaDefinitionError(
                `the ${kind} name '${name}' is ${byteLength} bytes — over Postgres's ${ConstraintNameFactory.IDENTIFIER_BYTE_LIMIT}-byte identifier ` +
                "limit, so Postgres would truncate it; choose a shorter name",
                { tableName, columnName: null }
            );
        }

        return name;
    }

    private static generated(kind: string, name: string, tableName: string): string
    {
        ConstraintNameFactory.requireGeneratedWithinLimit(kind, name, "name it explicitly with .name('…')", tableName);

        return name;
    }

    private static requireGeneratedWithinLimit(kind: string, name: string, advice: string, tableName: string): void
    {
        const byteLength = ConstraintNameFactory.byteLengthOf(name);

        if (byteLength > ConstraintNameFactory.IDENTIFIER_BYTE_LIMIT)
        {
            throw new SchemaDefinitionError(
                `the generated ${kind} name '${name}' is ${byteLength} bytes — over Postgres's ${ConstraintNameFactory.IDENTIFIER_BYTE_LIMIT}-byte ` +
                `identifier limit, so it would be truncated; ${advice}`,
                { tableName, columnName: null }
            );
        }
    }

    private static byteLengthOf(name: string): number
    {
        return ConstraintNameFactory.encoder.encode(name).byteLength;
    }
}

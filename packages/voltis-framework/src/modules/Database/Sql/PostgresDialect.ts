import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";

/**
 * The Postgres flavour of the dialect seam: `$n` parameter
 * placeholders, and identifiers escaped by double-quoting with `""`
 * doubling. Dots qualify — `user.email` escapes to `"user"."email"` —
 * which means one segment cannot contain a literal dot.
 */
export class PostgresDialect implements SqlDialect
{
    public parameterPlaceholder(position: number): string
    {
        return `$${position}`;
    }

    public escapeIdentifier(name: string): string
    {
        const segments = name.split(".");

        return segments
            .map((segment) =>
            {
                if (segment.length === 0)
                {
                    throw new SqlCompilationError(
                        `Identifier '${name}' contains an empty segment — dots qualify ` +
                        `(schema.table.column), so every segment needs a name.`
                    );
                }

                return `"${segment.replaceAll(`"`, `""`)}"`;
            })
            .join(".");
    }
}

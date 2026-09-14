import { Instant } from "@voltis/modules/DateTime/Instant";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlLexer } from "@voltis/modules/Database/Sql/SqlLexer";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The one surface that renders VALUES into SQL text — `toDebugSql()`
 * and `dumpDebugSql()` (`dump()` writes the placeholder text and a
 * parameter count, never this rendering), for the developer's eyes,
 * never executed and never called by the framework's own logging.
 * Every `$n` the lexer already
 * consumes is replaced by its parameter as a SQL literal: strings
 * quoted with quote doubling, numbers and bigints as digits, booleans
 * and NULL as keywords, the datetime primitives as quoted ISO text at
 * millisecond precision (the primitives' resolution) with their cast,
 * byte arrays as hex `::bytea`, arrays as `array[…]` (an empty one as
 * `'{}'`), documents as a quoted `::jsonb` literal. The lexer's spans
 * keep a `$n` inside a string, an identifier, a comment or a
 * dollar-quote untouched — there is no second scanner.
 */
export class DebugSqlRenderer
{
    /** Postgres's hex bytea form opens with a backslash and `x`. */
    private static readonly BYTEA_HEX_PREFIX: string = "\\x";

    public render(statement: CompiledStatement): string
    {
        const placeholders = new SqlLexer(statement.text).scan().positionalPlaceholders;
        let rendered = statement.text;

        // Replaced from the end, so an earlier span's offsets stay valid
        // after a later one changes the text's length.
        for (const placeholder of [...placeholders].reverse())
        {
            const value = statement.parameters[placeholder.index - 1];

            if (value === undefined)
            {
                throw new QueryBuildError(
                    `the statement names placeholder $${placeholder.index} but carries ${statement.parameters.length} parameter(s)`
                );
            }

            rendered = rendered.slice(0, placeholder.startIndex) + this.renderLiteral(value) + rendered.slice(placeholder.endIndex);
        }

        return rendered;
    }

    public renderLiteral(value: DatabaseValue): string
    {
        if (value === null)
        {
            return "null";
        }

        if (typeof value === "string")
        {
            return DebugSqlRenderer.quote(value);
        }

        if (typeof value === "number")
        {
            return Number.isFinite(value) ? String(value) : `${DebugSqlRenderer.quote(String(value))}::float8`;
        }

        if (typeof value === "bigint")
        {
            return value.toString();
        }

        if (typeof value === "boolean")
        {
            return value ? "true" : "false";
        }

        if (value instanceof Instant)
        {
            return `${DebugSqlRenderer.quote(value.toIso({ precision: IsoPrecision.Milliseconds }))}::timestamptz`;
        }

        if (value instanceof LocalDateTime)
        {
            return `${DebugSqlRenderer.quote(value.toIso({ precision: IsoPrecision.Milliseconds }))}::timestamp`;
        }

        if (value instanceof LocalDate)
        {
            return `${DebugSqlRenderer.quote(value.toIso())}::date`;
        }

        if (value instanceof LocalTime)
        {
            return `${DebugSqlRenderer.quote(value.toIso({ precision: IsoPrecision.Milliseconds }))}::time`;
        }

        if (value instanceof Date)
        {
            return `${DebugSqlRenderer.quote(value.toISOString())}::timestamptz`;
        }

        if (value instanceof Uint8Array)
        {
            return `'${DebugSqlRenderer.BYTEA_HEX_PREFIX}${Buffer.from(value).toString("hex")}'::bytea`;
        }

        if (Array.isArray(value))
        {
            return value.length === 0 ? "'{}'" : `array[${value.map((element) => this.renderLiteral(element)).join(", ")}]`;
        }

        return `${DebugSqlRenderer.quote(JSON.stringify(value))}::jsonb`;
    }

    private static quote(text: string): string
    {
        return `'${text.replaceAll("'", "''")}'`;
    }
}

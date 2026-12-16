import { ColumnValueDomain } from "#voltis/modules/Database/Schema/ColumnValueDomain";
import { JsonNumberText } from "#voltis/modules/Database/Drivers/JsonNumberText";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * In-memory equality for a column's keys, shared by identity tracking,
 * relation matching and commit checks. Coercion follows the column:
 * JSON primitives stay typed, bytea compares bytes, and integer/UUID
 * spellings use the existing server-input rules. The token never
 * replaces a cell bound into SQL. Unrecognised inputs keep a distinct
 * token, so a cached row cannot hide the server's input judgement.
 */
export class ColumnKeyEncoder
{
    public static normalise(cell: DatabaseValue, sqlType: string): string
    {
        return JSON.stringify(ColumnKeyEncoder.encodeCell(cell, sqlType));
    }

    private static encodeCell(cell: DatabaseValue, sqlType: string): DatabaseValue
    {
        if (cell === null)
        {
            return ["null"];
        }

        if (sqlType === "json" || sqlType === "jsonb")
        {
            return ColumnKeyEncoder.encodeJsonCell(cell);
        }

        if (Array.isArray(cell))
        {
            const elementSqlType = sqlType.endsWith("[]") ? sqlType.slice(0, -2) : sqlType;

            return ["array", cell.map((element) => ColumnKeyEncoder.encodeCell(
                element,
                Array.isArray(element) && elementSqlType !== "json" && elementSqlType !== "jsonb" ? sqlType : elementSqlType
            ))];
        }

        if (cell instanceof Uint8Array)
        {
            return ["bytes", Buffer.from(cell).toString("hex")];
        }

        if (sqlType === "bytea" && ColumnKeyEncoder.isScalarInput(cell))
        {
            const hexBytes = ColumnKeyEncoder.byteaHex(String(cell));

            return hexBytes === null ? ["bytea-input", cell] : ["bytes", hexBytes];
        }

        const storedForm = ColumnValueDomain.storedFormOfKey(cell, sqlType);

        if (storedForm !== null)
        {
            return ["scalar", storedForm];
        }

        if (ColumnKeyEncoder.isPlainObject(cell))
        {
            return ColumnKeyEncoder.encodeJsonCell(cell);
        }

        // These primitive binds use the same wire text. Do not extend
        // that equivalence to JSON, binary views or arbitrary objects.
        if (ColumnKeyEncoder.isScalarInput(cell) || ColumnKeyEncoder.isTemporal(cell))
        {
            return ["scalar", cell instanceof Date ? cell.toISOString() : String(cell)];
        }

        return ["unrecognised", String(cell)];
    }

    private static encodeJsonCell(cell: DatabaseValue): DatabaseValue
    {
        if (cell === null || (typeof cell === "number" && Number.isFinite(cell) === false))
        {
            return ["null"];
        }

        if (Array.isArray(cell))
        {
            return ["array", cell.map((element) => ColumnKeyEncoder.encodeJsonCell(element))];
        }

        if (ColumnKeyEncoder.isTemporal(cell))
        {
            return ["string", cell instanceof Date ? cell.toISOString() : String(cell)];
        }

        // A number a key's exact form keeps as its stored text, which no
        // JavaScript number can hold (`JsonNumberText.parseExactly()`).
        const rawNumberText = JsonNumberText.rawNumberTextOf(cell);

        if (rawNumberText !== null)
        {
            return ["number-text", rawNumberText];
        }

        if (ColumnKeyEncoder.isPlainObject(cell) || cell instanceof Uint8Array)
        {
            return ["object", Object.keys(cell).sort().map((propertyName) => [
                propertyName,
                ColumnKeyEncoder.encodeJsonCell(Reflect.get(cell, propertyName) as DatabaseValue),
            ])];
        }

        return [typeof cell, String(cell)];
    }

    /**
     * Recognised PostgreSQL bytea text spellings only. A malformed or
     * unmodelled spelling cannot alias stored bytes; SQL still receives
     * the original input and decides whether it is valid.
     */
    private static byteaHex(input: string): string | null
    {
        if (input.includes("\u0000") || input.isWellFormed() === false)
        {
            return null;
        }

        if (input.startsWith("\\x"))
        {
            return /^\\x(?:[ \t\r\n]*[\da-f]{2})*[ \t\r\n]*$/i.test(input)
                ? input.slice(2).replace(/[ \t\r\n]/g, "").toLowerCase()
                : null;
        }

        const encoded = Buffer.from(input, "utf8");
        const bytes: number[] = [];

        for (let index = 0; index < encoded.length; index += 1)
        {
            const byte = encoded[index] as number;

            if (byte !== 0x5c)
            {
                bytes.push(byte);
            }
            else if (encoded[index + 1] === 0x5c)
            {
                bytes.push(0x5c);
                index += 1;
            }
            else
            {
                const octal = encoded.subarray(index + 1, index + 4).toString("utf8");

                if (/^[0-3][0-7]{2}$/.test(octal) === false)
                {
                    return null;
                }

                bytes.push(Number.parseInt(octal, 8));
                index += 3;
            }
        }

        return Buffer.from(bytes).toString("hex");
    }

    private static isTemporal(cell: DatabaseValue): boolean
    {
        return cell instanceof Date || cell instanceof Instant || cell instanceof LocalDate
            || cell instanceof LocalDateTime || cell instanceof LocalTime;
    }

    private static isScalarInput(cell: DatabaseValue): boolean
    {
        return typeof cell === "string" || typeof cell === "number" || typeof cell === "bigint" || typeof cell === "boolean";
    }

    private static isPlainObject(value: DatabaseValue): value is { readonly [key: string]: DatabaseValue }
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}

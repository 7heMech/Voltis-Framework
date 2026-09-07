import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { UnrepresentableNumericValueError } from "@voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The per-cell conversions a query DECLARED — never validation of the
 * row: `count` / `rowNumber` / `rank` and `.asNumber()` cells parse
 * the driver's int8 text through the safe-integer guard, `.asBigInt()`
 * cells to `bigint`, `vector` cells from pgvector's text form to
 * `readonly number[]`; everything else passes through untouched, and
 * a SQL NULL is a value under every decode. Past the representable
 * domain the decode fails loud with `UnrepresentableNumericValueError`
 * — bending the value into a nearby representable one is exactly the
 * corruption the guarded decodes exist to prevent.
 */
export class RowDecoder
{
    private static readonly INTEGER_TEXT_PATTERN = /^-?\d+$/;

    private static readonly VECTOR_TEXT_PATTERN = /^\[(.*)\]$/;

    public decodeCell(value: DatabaseValue, decode: DeclaredDecode): DatabaseValue
    {
        if (value === null)
        {
            return null;
        }

        switch (decode)
        {
            case DeclaredDecode.None:
                return value;
            case DeclaredDecode.Number:
                return this.decodeSafeInteger(value);
            case DeclaredDecode.BigInt:
                return this.decodeBigInt(value);
            case DeclaredDecode.Vector:
                return this.decodeVector(value);
            default:
                return RowDecoder.unknownDecode(decode);
        }
    }

    /** A `count(*)` cell: int8 text under the safe-integer guard. */
    public decodeCount(value: DatabaseValue): number
    {
        return this.decodeSafeInteger(value);
    }

    public decodeSafeInteger(value: DatabaseValue): number
    {
        if (typeof value === "number")
        {
            if (Number.isSafeInteger(value))
            {
                return value;
            }

            throw new UnrepresentableNumericValueError("number", String(value));
        }

        if (typeof value === "bigint")
        {
            if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER))
            {
                return Number(value);
            }

            throw new UnrepresentableNumericValueError("number", value.toString());
        }

        if (typeof value === "string" && RowDecoder.INTEGER_TEXT_PATTERN.test(value))
        {
            const parsed = Number(value);

            if (Number.isSafeInteger(parsed))
            {
                return parsed;
            }
        }

        throw new UnrepresentableNumericValueError("number", RowDecoder.describe(value));
    }

    public decodeBigInt(value: DatabaseValue): bigint
    {
        if (typeof value === "bigint")
        {
            return value;
        }

        if (typeof value === "number" && Number.isSafeInteger(value))
        {
            return BigInt(value);
        }

        if (typeof value === "string" && RowDecoder.INTEGER_TEXT_PATTERN.test(value))
        {
            return BigInt(value);
        }

        throw new UnrepresentableNumericValueError("bigint", RowDecoder.describe(value));
    }

    /** pgvector's text form `[1,2,3]` — every component a finite number; an already-decoded array passes through. */
    public decodeVector(value: DatabaseValue): readonly number[]
    {
        if (Array.isArray(value))
        {
            if (value.every((component) => typeof component === "number" && Number.isFinite(component)))
            {
                return value as readonly number[];
            }

            throw new UnrepresentableNumericValueError("vector", RowDecoder.describe(value));
        }

        if (typeof value !== "string")
        {
            throw new UnrepresentableNumericValueError("vector", RowDecoder.describe(value));
        }

        const match = RowDecoder.VECTOR_TEXT_PATTERN.exec(value.trim());

        if (match === null)
        {
            throw new UnrepresentableNumericValueError("vector", value);
        }

        const body = match[1].trim();

        if (body.length === 0)
        {
            return [];
        }

        const componentTexts = body.split(",").map((component) => component.trim());
        const components = componentTexts.map((component) => Number(component));

        if (componentTexts.some((component) => component.length === 0) || components.some((component) => Number.isFinite(component) === false))
        {
            throw new UnrepresentableNumericValueError("vector", value);
        }

        return components;
    }

    private static describe(value: DatabaseValue): string
    {
        if (typeof value === "string")
        {
            return value;
        }

        if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean")
        {
            return String(value);
        }

        return `a ${Array.isArray(value) ? "array" : typeof value} value`;
    }

    private static unknownDecode(decode: never): never
    {
        throw new UnrepresentableNumericValueError(String(decode), "an unknown decode");
    }
}

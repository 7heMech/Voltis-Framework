import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { ProjectionEntry } from "@voltis/modules/Database/Query/Execution/Types/ProjectionEntry";
import type { ProjectionMap } from "@voltis/modules/Database/Query/Execution/ProjectionMap";
import type { RowDecoder } from "@voltis/modules/Database/Query/Execution/RowDecoder";

/**
 * Builds the output rows from the driver's flat rows and the
 * projection map: every cell lands on its output path (`createdAt`
 * flat, `users.createdAt` nested) after its declared decode, so rows
 * are keyed by property names and nested rows are assembled without
 * name guessing. The nested-null rule: a source the join made
 * nullable whose key cells — its primary key, or every column when it
 * has none — are all NULL becomes `null` as a whole. Hidden entries
 * (keyset ordering values) are stripped; two visible entries on one
 * path are refused before any row is built.
 *
 * An encrypted column's cell is decrypted here too, driven by the
 * cipher facts its projection entry carries — so every read shape
 * that assembles rows (`get()`, `returning()`, a stream's batch, a
 * page, a chunk) decrypts by construction, and none can hand back a
 * token as a value. Rows over a projection with no encrypted entry
 * never touch the cipher.
 */
/** A projection entry that carries cipher facts — the cells the assembler decrypts. */
type EncryptedProjectionEntry = ProjectionEntry & { readonly encryption: ColumnEncryption };

export class RowAssembler
{
    public constructor(private readonly decoder: RowDecoder, private readonly cipher: ColumnCipher) {}

    public async assemble(result: DriverQueryResult, projection: ProjectionMap): Promise<readonly DatabaseRow[]>
    {
        const visibleEntries = projection.visibleEntries();

        RowAssembler.requireDistinctPaths(visibleEntries);

        const encryptedEntries = visibleEntries.filter(RowAssembler.isEncryptedEntry);
        const rows: DatabaseRow[] = [];

        for (const driverRow of result.rows)
        {
            const outputRow = this.assembleRow(driverRow, visibleEntries, projection);

            for (const entry of encryptedEntries)
            {
                await this.decryptInPlace(outputRow, entry);
            }

            rows.push(outputRow);
        }

        return rows;
    }

    /** One projected cell without building a row — decoded, and decrypted when its entry says so; what `value()` reads. */
    public async assembleCell(value: DatabaseValue, entry: ProjectionEntry): Promise<DatabaseValue>
    {
        const decoded = this.decoder.decodeCell(value, entry.decode, entry.dimensions ?? null);

        return entry.encryption === undefined
            ? decoded
            : await this.cipher.decryptCell(decoded, entry.encryption, entry.path.join("."));
    }

    /** One cell under a declared decode with no projection entry behind it (a count, a plan) — a projected cell goes through `assembleCell`. */
    public decodeCell(value: DatabaseValue, decode: DeclaredDecode): DatabaseValue
    {
        return this.decoder.decodeCell(value, decode);
    }

    private assembleRow(
        driverRow: DatabaseRow,
        visibleEntries: readonly ProjectionEntry[],
        projection: ProjectionMap
    ): Record<string, DatabaseValue>
    {
        const outputRow: Record<string, DatabaseValue> = {};

        for (const entry of visibleEntries)
        {
            RowAssembler.setAtPath(
                outputRow,
                entry.path,
                this.decoder.decodeCell(RowAssembler.cellOf(driverRow, entry.alias), entry.decode, entry.dimensions ?? null)
            );
        }

        if (projection.isNested)
        {
            for (const source of projection.sources)
            {
                const isAbsent = source.nullable
                    && source.keyAliases.length > 0
                    && source.keyAliases.every((alias) => RowAssembler.cellOf(driverRow, alias) === null);

                if (isAbsent)
                {
                    outputRow[source.alias] = null;
                }
            }
        }

        return outputRow;
    }

    /** The row is the assembler's own, not yet handed out, so the token is replaced where it sits. */
    private async decryptInPlace(outputRow: Record<string, DatabaseValue>, entry: EncryptedProjectionEntry): Promise<void>
    {
        const token = RowAssembler.cellAtPath(outputRow, entry.path);

        // `undefined`: a nested source the join nulled as a whole; `null`:
        // a NULL cell, which was never encrypted.
        if (token === undefined || token === null)
        {
            return;
        }

        RowAssembler.setAtPath(outputRow, entry.path, await this.cipher.decryptCell(token, entry.encryption, entry.path.join(".")));
    }

    private static isEncryptedEntry(entry: ProjectionEntry): entry is EncryptedProjectionEntry
    {
        return entry.encryption !== undefined;
    }

    private static cellAtPath(outputRow: Record<string, DatabaseValue>, path: readonly string[]): DatabaseValue | undefined
    {
        let cursor: DatabaseValue | undefined = outputRow;

        for (const segment of path)
        {
            if (RowAssembler.isPlainRecord(cursor) === false)
            {
                return undefined;
            }

            cursor = cursor[segment];
        }

        return cursor;
    }

    private static cellOf(driverRow: DatabaseRow, alias: string): DatabaseValue
    {
        if (Object.hasOwn(driverRow, alias) === false)
        {
            throw new QueryBuildError(`the driver row carries no cell '${alias}' — the projection and the statement disagree`);
        }

        return driverRow[alias];
    }

    private static setAtPath(target: Record<string, DatabaseValue>, path: readonly string[], value: DatabaseValue): void
    {
        if (path.length === 0)
        {
            throw new QueryBuildError("a projected cell needs an output path");
        }

        let cursor = target;

        for (const segment of path.slice(0, -1))
        {
            const existing = cursor[segment];

            if (RowAssembler.isPlainRecord(existing))
            {
                cursor = existing;
                continue;
            }

            const nested: Record<string, DatabaseValue> = {};

            cursor[segment] = nested;
            cursor = nested;
        }

        cursor[path[path.length - 1]] = value;
    }

    private static isPlainRecord(value: DatabaseValue | undefined): value is Record<string, DatabaseValue>
    {
        return typeof value === "object"
            && value !== null
            && Array.isArray(value) === false
            && Object.getPrototypeOf(value) === Object.prototype;
    }

    /**
     * Every visible path lands on its own property: no two cells share
     * a path, and no segment is `__proto__` — assigned on a plain
     * object that key sets the prototype instead of a property, so a
     * cell would vanish or a nested object would become the row's
     * prototype. Every call site refuses it — an output alias, a table
     * name or alias, a query name, a values source and its columns, a
     * declared column property — so this is the backstop, not the guard.
     */
    private static requireDistinctPaths(entries: readonly ProjectionEntry[]): void
    {
        const seenPaths = new Set<string>();

        for (const entry of entries)
        {
            if (entry.path.includes("__proto__"))
            {
                throw new QueryBuildError(
                    `the projection lands a cell on '${entry.path.join(".")}' — '__proto__' sets a row's prototype rather than a property; name it differently`
                );
            }

            // NUL cannot appear in a path segment (identifiers refuse it), so the
            // joined key is unambiguous; the escape keeps the file plain text.
            const pathKey = entry.path.join("\0");

            if (seenPaths.has(pathKey))
            {
                throw new QueryBuildError(`the projection lands two cells on '${entry.path.join(".")}' — alias one of them`);
            }

            seenPaths.add(pathKey);
        }
    }
}

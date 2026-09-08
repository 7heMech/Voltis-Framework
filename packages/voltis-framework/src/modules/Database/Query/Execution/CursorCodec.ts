import { CursorProtection } from "@voltis/modules/Database/Types/CursorProtection";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { InvalidCursorError } from "@voltis/modules/Database/Errors/InvalidCursorError";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { PrototypeSafeJson } from "@voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { BoundLockbox } from "@voltis/modules/Encryption/BoundLockbox";
import type { Cursor } from "@voltis/modules/Database/Query/Execution/Types/Cursor";
import type { CursorDirection, CursorPayload, EncodedCell } from "@voltis/modules/Database/Query/Execution/Types/CursorPayload";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { OrderItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/** A decoded cursor: the boundary row's ordering values as the values they were, and the side it was minted for. */
export type DecodedCursor = {
    readonly direction: CursorDirection;
    readonly cells: readonly DatabaseValue[];
};

/**
 * Mints and reads keyset cursors. A cursor is a payload — the boundary
 * row's ordering values, tagged by kind so they round-trip as the
 * values they were, plus a fingerprint of the ordering — protected in
 * one of three modes: `Encrypted` (unreadable, unforgeable; the
 * fingerprint bound in as AAD so an intact token cannot be replayed
 * against a differently ordered query), `Signed` (readable, unforgeable)
 * or `Plain` (base64url of the UTF-8 JSON). Every failure to decrypt,
 * verify, decode or match the fingerprint is ONE `InvalidCursorError`
 * with no cause — the mode never leaks through the error.
 *
 * The lockbox is resolved through the container on first use and
 * memoised: `EncryptionManager` is a framework singleton registered
 * ahead of Database, so production never misses it, and a hand-wired
 * container without Encryption fails loud at the first protected
 * cursor rather than at boot.
 */
export class CursorCodec
{
    public static readonly PURPOSE: string = "database.pagination-cursor";

    private static readonly PAYLOAD_VERSION = 1;
    private static readonly FINGERPRINT_LENGTH = 16;
    private static readonly PLAIN_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
    private static readonly CELL_TAGS: ReadonlySet<string> = new Set(["null", "string", "number", "boolean", "bigint", "instant", "date", "datetime", "time"]);

    private lockboxPromise: Promise<BoundLockbox> | null = null;

    public constructor(
        private readonly container: ServiceContainer,
        public readonly defaultProtection: CursorProtection
    )
    {
    }

    /** Sixteen hex characters of SHA-256 over the stable JSON of the ordering — what binds a cursor to its query. */
    public static fingerprint(orderBy: readonly OrderItemNode[]): string
    {
        const orderSpec = orderBy.map((item) => ({ expression: item.expression, direction: item.direction, nulls: item.nulls }));
        const hasher = new Bun.CryptoHasher("sha256");

        hasher.update(CursorCodec.stableJson(orderSpec));

        return hasher.digest("hex").slice(0, CursorCodec.FINGERPRINT_LENGTH);
    }

    public async encode(cells: readonly DatabaseValue[], direction: CursorDirection, fingerprint: string, protection: CursorProtection): Promise<Cursor>
    {
        const payload: CursorPayload = {
            version: CursorCodec.PAYLOAD_VERSION,
            fingerprint,
            direction,
            cells: cells.map((cell) => CursorCodec.encodeCell(cell)),
        };
        const json = JSON.stringify(payload);

        switch (protection)
        {
            case CursorProtection.Plain:
                return Buffer.from(new TextEncoder().encode(json)).toString("base64url") as Cursor;
            case CursorProtection.Signed:
                return (await this.lockbox()).sign(json, { aad: fingerprint }) as Cursor;
            case CursorProtection.Encrypted:
                return await (await this.lockbox()).encrypt(json, { aad: fingerprint }) as Cursor;
            default:
                return CursorCodec.unknownProtection(protection);
        }
    }

    public async decode(token: string, fingerprint: string, protection: CursorProtection): Promise<DecodedCursor>
    {
        const json = await this.unprotect(token, fingerprint, protection);
        const payload = CursorCodec.parsePayload(json);

        if (payload.fingerprint !== fingerprint)
        {
            throw new InvalidCursorError();
        }

        return { direction: payload.direction, cells: payload.cells.map((cell) => CursorCodec.decodeCell(cell)) };
    }

    private async unprotect(token: string, fingerprint: string, protection: CursorProtection): Promise<string>
    {
        switch (protection)
        {
            case CursorProtection.Plain:
                return CursorCodec.decodePlain(token);
            case CursorProtection.Signed:
            {
                const verified = (await this.lockbox()).tryVerify(token, { aad: fingerprint });

                if (verified.ok === false)
                {
                    throw new InvalidCursorError();
                }

                return verified.value;
            }
            case CursorProtection.Encrypted:
            {
                const decrypted = await (await this.lockbox()).tryDecrypt(token, { aad: fingerprint });

                if (decrypted.ok === false)
                {
                    throw new InvalidCursorError();
                }

                return decrypted.value;
            }
            default:
                return CursorCodec.unknownProtection(protection);
        }
    }

    /** base64url of UTF-8 JSON, refused — never repaired — when the bytes are not well-formed UTF-8. */
    private static decodePlain(token: string): string
    {
        if (token.length === 0 || CursorCodec.PLAIN_TOKEN_PATTERN.test(token) === false)
        {
            throw new InvalidCursorError();
        }

        try
        {
            return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(token, "base64url"));
        }
        catch
        {
            // Malformed UTF-8 is a refusal, not a repair. The cause is
            // deliberately not carried: which check a token failed is
            // exactly what the protected modes exist to withhold.
            throw new InvalidCursorError();
        }
    }

    /** Prototype-safe parse, then every field validated to its domain. */
    private static parsePayload(json: string): CursorPayload
    {
        let parsed: unknown;

        try
        {
            parsed = PrototypeSafeJson.parse<unknown>(json);
        }
        catch
        {
            // Unparseable, or carrying a prototype-pollution key the
            // prototype-safe parser refuses. One answer either way.
            throw new InvalidCursorError();
        }

        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        {
            throw new InvalidCursorError();
        }

        const record = parsed as Record<string, unknown>;
        const isValid = record["version"] === CursorCodec.PAYLOAD_VERSION
            && typeof record["fingerprint"] === "string"
            && record["fingerprint"].length === CursorCodec.FINGERPRINT_LENGTH
            && (record["direction"] === "after" || record["direction"] === "before")
            && Array.isArray(record["cells"])
            && record["cells"].every((cell) => CursorCodec.isEncodedCell(cell));

        if (isValid === false)
        {
            throw new InvalidCursorError();
        }

        return {
            version: CursorCodec.PAYLOAD_VERSION,
            fingerprint: record["fingerprint"] as string,
            direction: record["direction"] as CursorDirection,
            cells: record["cells"] as readonly EncodedCell[],
        };
    }

    private static isEncodedCell(cell: unknown): cell is EncodedCell
    {
        if (typeof cell !== "object" || cell === null || Array.isArray(cell))
        {
            return false;
        }

        const tagged = cell as { readonly t?: unknown; readonly v?: unknown };

        if (typeof tagged.t !== "string" || CursorCodec.CELL_TAGS.has(tagged.t) === false)
        {
            return false;
        }

        switch (tagged.t)
        {
            case "null":
                return tagged.v === undefined;
            case "number":
                return typeof tagged.v === "number" && Number.isFinite(tagged.v);
            case "boolean":
                return typeof tagged.v === "boolean";
            default:
                return typeof tagged.v === "string";
        }
    }

    /** An ordering value as the cursor carries it, chosen by the value's identity; a kind a keyset cannot compare is refused at build time. */
    private static encodeCell(value: DatabaseValue): EncodedCell
    {
        if (value === null)
        {
            return { t: "null" };
        }

        if (typeof value === "string")
        {
            return { t: "string", v: value };
        }

        if (typeof value === "number")
        {
            if (Number.isFinite(value) === false)
            {
                throw new QueryBuildError("a keyset ordering value must be a finite number to ride a cursor");
            }

            return { t: "number", v: value };
        }

        if (typeof value === "boolean")
        {
            return { t: "boolean", v: value };
        }

        if (typeof value === "bigint")
        {
            return { t: "bigint", v: value.toString() };
        }

        if (value instanceof Instant)
        {
            return { t: "instant", v: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof LocalDate)
        {
            return { t: "date", v: value.toIso() };
        }

        if (value instanceof LocalDateTime)
        {
            return { t: "datetime", v: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof LocalTime)
        {
            return { t: "time", v: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof Date)
        {
            return { t: "instant", v: value.toISOString() };
        }

        throw new QueryBuildError(
            "a keyset ordering value must be a scalar — text, number, boolean, bigint or a datetime primitive; " +
            "order by such a column to paginate"
        );
    }

    private static decodeCell(cell: EncodedCell): DatabaseValue
    {
        try
        {
            switch (cell.t)
            {
                case "null":
                    return null;
                case "string":
                    return cell.v;
                case "number":
                    return cell.v;
                case "boolean":
                    return cell.v;
                case "bigint":
                    return BigInt(cell.v);
                case "instant":
                    return Instant.fromIso(cell.v);
                case "date":
                    return LocalDate.parse(cell.v);
                case "datetime":
                    return LocalDateTime.parse(cell.v);
                case "time":
                    return LocalTime.parse(cell.v);
                default:
                    return CursorCodec.unknownCell(cell);
            }
        }
        catch (parseFailure)
        {
            if (parseFailure instanceof InvalidCursorError)
            {
                throw parseFailure;
            }

            // A temporal that will not parse is a bad cursor like any
            // other; the parser's own message stays out of it.
            throw new InvalidCursorError();
        }
    }

    private async lockbox(): Promise<BoundLockbox>
    {
        if (this.lockboxPromise === null)
        {
            this.lockboxPromise = this.container.resolve(EncryptionManager)
                .then((manager) => manager.forPurpose(CursorCodec.PURPOSE))
                .catch((resolutionFailure: unknown) =>
                {
                    // A failed resolution is not memoised, so a container
                    // that gains Encryption later is not stuck on the
                    // first miss.
                    this.lockboxPromise = null;
                    throw resolutionFailure;
                });
        }

        return await this.lockboxPromise;
    }

    /**
     * Deterministic JSON for the fingerprint: keys sorted at every
     * level, every value kind the AST can carry rendered the same way
     * every time — temporals by their ISO text, bigints and bytes by
     * a tagged form — so the same ordering always hashes the same.
     */
    private static stableJson(value: unknown): string
    {
        return JSON.stringify(CursorCodec.stableForm(value));
    }

    private static stableForm(value: unknown): unknown
    {
        if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean")
        {
            return value;
        }

        if (typeof value === "bigint")
        {
            return { $bigint: value.toString() };
        }

        if (value instanceof Instant)
        {
            return { $instant: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof LocalDate)
        {
            return { $date: value.toIso() };
        }

        if (value instanceof LocalDateTime)
        {
            return { $datetime: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof LocalTime)
        {
            return { $time: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof Date)
        {
            return { $instant: value.toISOString() };
        }

        if (value instanceof Uint8Array)
        {
            return { $bytes: Buffer.from(value).toString("hex") };
        }

        if (Array.isArray(value))
        {
            return value.map((element) => CursorCodec.stableForm(element));
        }

        if (typeof value === "object")
        {
            const sorted: Record<string, unknown> = {};

            for (const key of Object.keys(value as Record<string, unknown>).sort())
            {
                sorted[key] = CursorCodec.stableForm((value as Record<string, unknown>)[key]);
            }

            return sorted;
        }

        return String(value);
    }

    private static unknownProtection(protection: never): never
    {
        throw new QueryBuildError(`unknown cursor protection '${String(protection)}'`);
    }

    private static unknownCell(_cell: never): never
    {
        throw new InvalidCursorError();
    }
}

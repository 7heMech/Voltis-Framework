import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import type { CursorDirection } from "#voltis/modules/Database/Query/Execution/Types/CursorPayload";

/**
 * The one `code` a `CursorDirectionError` carries — this class's member
 * of the `DatabaseQueryBuildCode` union. A value outside the union would
 * fail the override's assignability check, so the alias cannot drift.
 */
type CursorDirectionCode = "database-cursor-direction";

/**
 * A cursor the codec ACCEPTED was handed to the wrong side of the walk:
 * a page's `nextCursor` passed as `before`, or its `previousCursor` as
 * `after`. A cursor's payload direction is load-bearing — the boundary
 * predicate is built for the direction the token was minted in — so
 * the walk refuses rather than silently walking the other way.
 *
 * Subclasses `QueryBuildError` (a refusal before any statement runs, so
 * existing `instanceof QueryBuildError` sites keep matching) and adds
 * identity plus both directions as structured fields, so a caller can
 * name the parameters the cursor was given in without reading message
 * text. Reachable only after the codec accepted the token: a tampered
 * or foreign cursor is an `InvalidCursorError` and never gets this far.
 */
export class CursorDirectionError extends QueryBuildError
{
    public static override readonly displayName: string = "CursorDirectionError";

    public override readonly code: CursorDirectionCode = "database-cursor-direction";

    /** The side of the walk the cursor was given to. */
    public readonly givenAs: CursorDirection;

    /** The side of the walk the cursor was minted for. */
    public readonly mintedAs: CursorDirection;

    public constructor(givenAs: CursorDirection, mintedAs: CursorDirection, options?: { cause?: unknown })
    {
        super(
            `the cursor given to ${givenAs} was minted as a ${mintedAs === "after" ? "nextCursor" : "previousCursor"} — ` +
            `pass it as ${mintedAs}`,
            options
        );
        this.name = "CursorDirectionError";
        this.givenAs = givenAs;
        this.mintedAs = mintedAs;
    }
}

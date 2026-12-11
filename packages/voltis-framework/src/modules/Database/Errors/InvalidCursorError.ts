import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * `paginate()` was given a cursor it refuses: malformed, issued under
 * another protection mode, issued for a different query or ordering,
 * or tampered with. ONE fixed message for every cause, deliberately —
 * which cause fired would tell a client which protection mode is in
 * force and which check it failed, exactly what the encrypted and
 * signed modes exist to hide.
 *
 * For the same reason the cursor codec never threads the underlying
 * failure as `cause`: a `TamperedPayloadError` beside a JSON error
 * would leak through `cause` what the message withholds. The
 * constructor still accepts `{ cause }` because every class in the
 * family does — the codec simply never passes one.
 */
export class InvalidCursorError extends DatabaseError
{
    public static override readonly displayName: string = "InvalidCursorError";

    public override readonly code = "database-cursor-invalid" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "The pagination cursor is invalid: it could not be decoded, it was issued for a different query " +
            "or ordering, or it has been tampered with. Request the first page again.",
            options
        );
        this.name = "InvalidCursorError";
    }
}

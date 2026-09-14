/**
 * How a keyset pagination cursor is protected on its way through the
 * client (`database.pagination.cursor`, overridable per call with
 * `paginate({ cursor })`).
 *
 *   Encrypted — the default: the cursor is unreadable, unforgeable and
 *               bound to its query's ordering. Closes both gaps a
 *               readable cursor has — it discloses the ordering values
 *               of the last row even when that column is not selected,
 *               and it lets a client craft cursors to probe that
 *               column's distribution.
 *   Signed    — readable but tamper-evident: forgery is refused,
 *               disclosure is accepted.
 *   Plain     — inspectable and unverified: the documented opt-out for
 *               cursors a client is meant to read.
 *
 * The Database codec applies the mode; every refusal is one
 * `InvalidCursorError`, whatever the mode.
 */
export const CursorProtection = {
    Encrypted: "encrypted",
    Signed: "signed",
    Plain: "plain",
} as const;

export type CursorProtection = typeof CursorProtection[keyof typeof CursorProtection];

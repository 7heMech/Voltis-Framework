/**
 * What the key judge makes of a finder's key cell as input for its column:
 *
 * - `readable`: the server reads it as a value of the column's type;
 * - `unreadable`: the server cannot read it as a value of the type, or no
 *   column of the type can store it; or, for an integer, uuid or text
 *   column, it is not a string, a number, a bigint or a boolean — an
 *   array, a `Date`, bytes, any other object — which the finders take as
 *   no key of such a column. Either way a finder answers the key as one
 *   no row holds, with nothing sent;
 * - `unjudged`: the judge does not model the column's type, so the query
 *   builder's value checks and the server decide.
 */
export type KeyInputVerdict = "readable" | "unreadable" | "unjudged";

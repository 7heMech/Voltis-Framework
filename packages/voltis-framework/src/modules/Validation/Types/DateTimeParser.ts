/**
 * Parser used to coerce an ISO 8601 string comparand into the target
 * datetime type. Returns `null` to signal "the string didn't parse" —
 * the rule surfaces that as a clean validation failure rather than
 * throwing.
 */
export type DateTimeParser<ValueType> = (input: string) => ValueType | null;

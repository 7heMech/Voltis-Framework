/**
 * An upsert's values argument: the insert columns its match leaves out —
 * required when one of them has to be written, and optional when the
 * match already gives the INSERT every column it needs.
 */
export type UpsertValuesArgument<RemainingValues extends object> =
    {} extends RemainingValues ? [values?: RemainingValues] : [values: RemainingValues];

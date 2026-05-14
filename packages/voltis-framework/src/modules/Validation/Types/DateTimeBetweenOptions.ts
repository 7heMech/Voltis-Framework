/**
 * Options accepted by the `.between(low, high, options?)` chain method
 * on every datetime field validator.
 *
 *  - `inclusive` (default `true`) — whether the upper bound is treated
 *    as a closed (`<=`) or half-open (`<`) endpoint. The lower bound is
 *    always closed; ranges read left-inclusive in every Voltis API.
 */
export type DateTimeBetweenOptions = {
    readonly inclusive?: boolean;
};

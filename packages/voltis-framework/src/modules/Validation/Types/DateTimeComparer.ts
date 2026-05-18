/**
 * Three-way comparison between two parsed instances of a datetime
 * type. Returns `-1` if the left is before, `1` if after, `0` if
 * equal. Every Voltis datetime type exposes a `compareTo` method
 * matching this shape.
 */
export type DateTimeComparer<ValueType> = (left: ValueType, right: ValueType) => -1 | 0 | 1;

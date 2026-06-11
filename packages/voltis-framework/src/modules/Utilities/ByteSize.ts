/**
 * Expressive factory for byte counts, so any size setting reads as
 * intent rather than arithmetic:
 *
 *     maxBodySize: ByteSize.mebibytes(16)   // instead of 16777216
 *     router.post("/import", handler).maxBodySize(ByteSize.kibibytes(64));
 *     maxBytes: ByteSize.mebibytes(10)      // e.g. log-rotation thresholds
 *
 * Units are IEC binary (1 KiB = 1024 bytes). Every factory returns a
 * plain integer byte count — raw numbers remain accepted everywhere a
 * ByteSize value is, so the class is pure convenience, not a wrapper
 * type. Fractional unit values are supported (`mebibytes(1.5)`); the
 * resulting byte count is floored to a whole number of bytes.
 * Non-finite, negative, or negative-zero input throws a `RangeError`.
 */
export class ByteSize
{
    private static readonly BYTES_PER_KIBIBYTE = 1024;
    private static readonly BYTES_PER_MEBIBYTE = 1024 * 1024;
    private static readonly BYTES_PER_GIBIBYTE = 1024 * 1024 * 1024;

    public static bytes(value: number): number
    {
        return ByteSize.toByteCount(value, 1, "bytes");
    }

    public static kibibytes(value: number): number
    {
        return ByteSize.toByteCount(value, ByteSize.BYTES_PER_KIBIBYTE, "kibibytes");
    }

    public static mebibytes(value: number): number
    {
        return ByteSize.toByteCount(value, ByteSize.BYTES_PER_MEBIBYTE, "mebibytes");
    }

    public static gibibytes(value: number): number
    {
        return ByteSize.toByteCount(value, ByteSize.BYTES_PER_GIBIBYTE, "gibibytes");
    }

    /**
     * Whether a value is usable as a byte-count limit: a positive whole
     * number of bytes within safe-integer range. The shared predicate
     * behind the `http.maxBodySize` boot validation and the route-level
     * `.maxBodySize(...)` argument check.
     */
    public static isPositiveByteCount(value: unknown): value is number
    {
        return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
    }

    private static toByteCount(value: number, bytesPerUnit: number, unitName: string): number
    {
        // `-0 < 0` is false in IEEE 754, so the sign bit is checked
        // explicitly — a negative-signed zero is always a caller bug. And
        // `String(-0)` renders as "0", which would hide the sign from the
        // message, so -0 is rendered by hand.
        if (Number.isFinite(value) === false || value < 0 || Object.is(value, -0))
        {
            const renderedValue = Object.is(value, -0) ? "-0" : String(value);

            throw new RangeError(
                `ByteSize.${unitName}() requires a finite, non-negative number, got ${renderedValue}.`
            );
        }

        const byteCount = Math.floor(value * bytesPerUnit);

        if (Number.isSafeInteger(byteCount) === false)
        {
            throw new RangeError(
                `ByteSize.${unitName}(${String(value)}) exceeds the safe integer range of byte counts.`
            );
        }

        return byteCount;
    }
}

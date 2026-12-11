import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown by `PayloadSerializer.decode` when a token cannot be parsed
 * as a Lockbox envelope. Distinct from `TamperedPayloadError` —
 * `InvalidPayloadError` means "this doesn't look like a Lockbox
 * payload at all" (wrong shape, wrong encoding, missing field),
 * while `TamperedPayloadError` means "this is a well-formed payload
 * whose auth tag does not verify".
 *
 * The two share a `try/catch` cost — both are caller-input errors —
 * but they signal different things. A `TamperedPayloadError` may
 * indicate an active attack; an `InvalidPayloadError` almost always
 * indicates a caller bug (passing a non-Lockbox string into
 * `Lockbox.decrypt`).
 *
 * `reason` is one of a small set of stable strings so consumers can
 * branch:
 *   - `"not-base64url"`          — outer wrapper failed base64url decode
 *   - `"not-json"`               — inner content failed JSON parse
 *   - `"missing-field:<name>"`   — required envelope field absent
 *   - `"field-type:<name>"`      — field present but wrong type
 *   - `"field-length:<name>"`    — field present but wrong byte length
 *   - `"empty-input"`            — caller passed an empty string
 */
export class InvalidPayloadError extends EncryptionError
{
    public static override readonly displayName: string = "InvalidPayloadError";

    public override readonly code = "encryption-invalid-payload" as const;
    public readonly reason: string;

    public constructor(reason: string, options?: { cause?: unknown })
    {
        super(
            `Encrypted payload could not be parsed: ${reason}. ` +
            `The input does not look like a Lockbox token — check that the value ` +
            `you passed to 'Lockbox.decrypt' was produced by 'Lockbox.encrypt'.`,
            options
        );
        this.name = "InvalidPayloadError";
        this.reason = reason;
    }
}

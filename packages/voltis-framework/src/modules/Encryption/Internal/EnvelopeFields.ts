import { InvalidPurposeError } from "#voltis/modules/Encryption/Errors/InvalidPurposeError";

/**
 * Single source of truth for envelope-field constants and the AAD
 * binding format. Any change to these values is a wire-format change
 * — see `PAYLOAD_VERSION` and the format-rotation discipline in the
 * encryption module plan.
 *
 * `buildAad` is the only path the cipher's AAD is constructed
 * through. Both encrypt and decrypt call this with the same inputs;
 * the version + purpose binding is always-on (even when the caller
 * omits user-AAD), so tampering with the envelope's `v` or `purpose`
 * fields fails authentication automatically.
 */
export class EnvelopeFields
{
    public static readonly displayName: string = "EnvelopeFields";

    /**
     * Current payload-format version. Bumped only when the wire
     * format changes in a way that requires a new decrypt path.
     */
    public static readonly PAYLOAD_VERSION: number = 1;

    /**
     * All versions this runtime knows how to decode. New entries are
     * added when a new wire format ships; old entries are kept so
     * payloads from prior Voltis versions stay decryptable.
     */
    public static readonly SUPPORTED_VERSIONS: readonly number[] = [1];

    /**
     * Wire-format envelope field names. Centralised so the
     * serializer, the drivers, and any future tooling that inspects
     * payloads share one set of strings. Snake_case where the wire
     * convention differs from the camelCase in-memory type
     * (`mac_alg` ↔ `macAlg`).
     */
    public static readonly FIELD_VERSION: string  = "v";
    public static readonly FIELD_ALG: string      = "alg";
    public static readonly FIELD_KID: string      = "kid";
    public static readonly FIELD_IV: string       = "iv";
    public static readonly FIELD_DATA: string     = "data";
    public static readonly FIELD_TAG: string      = "tag";
    public static readonly FIELD_MAC: string      = "mac";
    public static readonly FIELD_MAC_ALG: string  = "mac_alg";
    public static readonly FIELD_PURPOSE: string  = "purpose";

    /**
     * Build the AAD bytes the cipher actually sees. Deterministic,
     * version-prefixed, null-separated; both encrypt and decrypt
     * call this with the same inputs.
     *
     * Format: `utf8("v<N>\\x00") || utf8(purpose ?? "") || utf8("\\x00") || (userAad ?? empty)`
     *
     * Three things are bound into the auth tag here:
     *   1. **Payload version** — tampering with `v` fails authentication.
     *   2. **Purpose** — tampering with `purpose` (or omitting it on
     *      decrypt) fails authentication.
     *   3. **User AAD** — caller-provided context (row ID, user ID,
     *      etc.). Optional; framework AAD floor (version + purpose)
     *      is always present even when this is absent.
     *
     * The null bytes are mandatory separators — without them,
     * `purpose="user", userAad="1"` would collide with
     * `purpose="user1", userAad=""` and an attacker who controls
     * either field could shift bytes between the two without
     * changing the concatenation.
     */
    public static buildAad(
        version: number,
        purpose: string | null,
        userAad: string | Buffer | undefined
    ): Buffer
    {
        // Choke-point guard for the boundary-shift invariant. If
        // `purpose` were allowed to contain `\x00`, the decoder
        // could not unambiguously distinguish where the purpose
        // segment ends and the user-AAD begins:
        //   (purpose="foo",    userAad="\x00bar") → v1\x00foo\x00\x00bar
        //   (purpose="foo\x00", userAad="bar")    → v1\x00foo\x00\x00bar  (identical)
        // Both inputs produce byte-identical AAD, byte-identical
        // auth tags, and an attacker who controls either field
        // could shift bytes between them at will — defeating the
        // separator the entire format exists to provide.
        //
        // `EncryptionManager.createBoundLockbox` enforces the same
        // rule earlier (at `forPurpose(...)` call time) for a
        // friendlier failure point; this guard is the load-bearing
        // backstop that protects the invariant regardless of how
        // the AAD construction is reached (future code paths,
        // custom drivers, tests bypassing the manager, etc.).
        //
        // `userAad` is NOT guarded — it's the final segment with
        // nothing after it, so `\x00` inside userAad cannot create
        // any boundary ambiguity.
        if (purpose !== null && purpose.includes("\x00") === true)
        {
            throw new InvalidPurposeError("contains-null-byte");
        }

        const versionBytes = Buffer.from(`v${version}\x00`, "utf8");
        const purposeBytes = Buffer.from(purpose ?? "", "utf8");
        const separatorByte = Buffer.from("\x00", "utf8");
        const userAadBytes = this.normaliseUserAad(userAad);

        return Buffer.concat([versionBytes, purposeBytes, separatorByte, userAadBytes]);
    }

    private static normaliseUserAad(userAad: string | Buffer | undefined): Buffer
    {
        if (userAad === undefined)
        {
            return Buffer.alloc(0);
        }

        if (Buffer.isBuffer(userAad))
        {
            return userAad;
        }

        return Buffer.from(userAad, "utf8");
    }
}

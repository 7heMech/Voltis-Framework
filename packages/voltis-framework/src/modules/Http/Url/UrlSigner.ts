import { Clock } from "@voltis/modules/DateTime/Clock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import type { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";

// Purpose label for the HKDF-derived signing key. Isolates URL signatures from
// every other signing/encryption use of APP_KEY (cookies, etc.).
const URL_SIGNATURE_PURPOSE = "voltis.url-signature";

// The signed expiry payload is a TAGGED string, never a bare number, so the
// permanent case can never collide with a real timestamp: a numeric sentinel
// such as "0" would be indistinguishable from a link expiring at epoch 0. The
// tag makes the kind (permanent vs expiring) explicit instead of inferring it
// from the value space. Expiring links carry epoch MILLISECONDS — Instant's
// full internal precision — so the expiry is honoured to the millisecond rather
// than floored to a whole second. Both forms are bound into the MAC, so neither
// can be swapped or edited without breaking verification.
const PERMANENT_PAYLOAD = "permanent";
const EXPIRY_PAYLOAD_PREFIX = "expires-at-epoch-ms:";

/**
 * The cryptographic half of signed URLs. Produces and verifies the opaque
 * `signature` token, binding a caller-supplied canonical string (the route's
 * name + path + query) as AAD and carrying any expiry as the signed value.
 *
 * It owns NO URL knowledge — canonicalisation lives in {@link UrlGenerator},
 * which builds the identical canonical string on both the sign and verify
 * paths. This class only signs a string + optional expiry and checks them back.
 *
 * No new crypto is introduced: it delegates to the Encryption module's
 * purpose-bound HMAC (`EncryptionManager.forPurpose(...).sign / .tryVerify`),
 * inheriting timing-safe comparison, key rotation (kid), and tamper detection.
 * The injected manager is used — never the global `Lockbox` facade — because a
 * wired service threads its dependency rather than reaching for a global.
 */
export class UrlSigner
{
    private readonly encryptionManager: EncryptionManager;

    public constructor(encryptionManager: EncryptionManager)
    {
        this.encryptionManager = encryptionManager;
    }

    /**
     * Sign a canonical string, optionally binding an expiry instant. The expiry
     * is the recoverable signed value (tamper-proof inside the MAC); the
     * canonical string is bound as AAD (authenticated, not recoverable).
     */
    public createSignature(canonicalString: string, expiresAt: Instant | null): string
    {
        const expiryPayload = expiresAt === null
            ? PERMANENT_PAYLOAD
            : `${EXPIRY_PAYLOAD_PREFIX}${expiresAt.toEpochMilliseconds()}`;

        return this.encryptionManager
            .forPurpose(URL_SIGNATURE_PURPOSE)
            .sign(expiryPayload, { aad: canonicalString });
    }

    /**
     * Verify a token against the canonical string it should have been signed
     * over, then confirm any encoded expiry has not elapsed. Returns `false`
     * for any failure — bad signature, wrong key, tampered canonical, or an
     * expired link — never throws on a verification failure.
     */
    public verifySignature(canonicalString: string, token: string): boolean
    {
        const result = this.encryptionManager
            .forPurpose(URL_SIGNATURE_PURPOSE)
            .tryVerify(token, { aad: canonicalString });

        if (result.ok === false)
        {
            return false;
        }

        return this.isWithinExpiry(result.value);
    }

    private isWithinExpiry(expiryPayload: string): boolean
    {
        // `expiryPayload` is recovered from inside the MAC (tryVerify already
        // passed), so it is byte-identical to what createSignature produced and
        // is never attacker-controlled — the tag classification and Number()
        // parse below operate on a trusted, well-formed value.
        if (expiryPayload === PERMANENT_PAYLOAD)
        {
            return true;
        }

        if (expiryPayload.startsWith(EXPIRY_PAYLOAD_PREFIX) === false)
        {
            // An unrecognised payload shape is impossible for a token this class
            // produced; fail closed (treat as invalid) rather than ever falling
            // through to "permanent".
            return false;
        }

        const epochMilliseconds = Number(expiryPayload.slice(EXPIRY_PAYLOAD_PREFIX.length));

        if (Number.isFinite(epochMilliseconds) === false)
        {
            return false;
        }

        return Clock.now().isAfter(Instant.fromEpochMilliseconds(epochMilliseconds)) === false;
    }
}

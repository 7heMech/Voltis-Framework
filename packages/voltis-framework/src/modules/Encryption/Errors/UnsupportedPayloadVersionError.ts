import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when a payload's `v` field names a payload-format version
 * this runtime does not know how to decode. The versioned envelope
 * is the framework's escape hatch for evolving the wire format — old
 * payloads stay decryptable forever via the decrypt-time version
 * switch, and a payload from a newer Voltis version arriving at an
 * older runtime fails loud rather than silently producing nonsense.
 *
 * If you see this, the producing runtime is on a newer Voltis than
 * this consumer. Upgrade the consumer or re-encrypt the data under
 * a version both runtimes share.
 */
export class UnsupportedPayloadVersionError extends EncryptionError
{
    public static override readonly displayName: string = "UnsupportedPayloadVersionError";

    public override readonly code = "encryption-unsupported-payload-version" as const;
    public readonly version: number;
    public readonly supportedVersions: readonly number[];

    public constructor(version: number, supportedVersions: readonly number[], options?: { cause?: unknown })
    {
        super(
            `Encrypted payload version ${version} is not supported by this Voltis runtime. ` +
            `Supported versions: ${supportedVersions.join(", ")}. ` +
            `This usually means the payload was produced by a newer Voltis version — ` +
            `upgrade the framework or re-encrypt the data under a shared version.`,
            options
        );
        this.name = "UnsupportedPayloadVersionError";
        this.version = version;
        this.supportedVersions = supportedVersions;
    }
}

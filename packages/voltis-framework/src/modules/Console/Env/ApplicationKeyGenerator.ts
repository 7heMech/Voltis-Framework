import { randomBytes } from "node:crypto";

import { KeyManager } from "#voltis/modules/Encryption/KeyManager";
import type { KeyMaterial } from "#voltis/modules/Encryption/Types/KeyMaterial";

export type GeneratedApplicationKey = {
    /** The full env value: `base64:` + standard-base64 of 32 random bytes. */
    readonly raw: string;
    /** The parsed material — carries the `kid`, safe to print. */
    readonly material: KeyMaterial;
};

/**
 * Generates APP_KEY values in the exact canonical form
 * `KeyManager.parseAppKey` consumes: 32 random bytes, standard-base64
 * alphabet, `base64:` prefix. Every generated key round-trips through
 * the real parser before use, so the generator and the runtime can
 * never drift on format — byte-for-byte parser agreement, forever.
 */
export class ApplicationKeyGenerator
{
    public static readonly displayName: string = "ApplicationKeyGenerator";

    public static generate(): GeneratedApplicationKey
    {
        const raw = `base64:${randomBytes(32).toString("base64")}`;

        return {
            raw: raw,
            material: KeyManager.parseAppKey(raw),
        };
    }
}

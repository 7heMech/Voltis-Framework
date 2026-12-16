import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { PublicFile } from "#voltis/modules/Http/PublicFiles/Types/PublicFile";

/**
 * A public file that was on disk when the request asked for it, with the
 * size and modification time it had then, which its validators are made
 * from.
 */
export type ServablePublicFile = {
    readonly publicFile: PublicFile;
    readonly sizeInBytes: number;
    readonly modifiedAt: Instant;
};

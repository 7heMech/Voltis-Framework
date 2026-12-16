import type { PlainDataExtension } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";

/**
 * One encoding walk's state: the extensions asked about each object,
 * and the objects being encoded around the current one, so a cycle is
 * found.
 */
export type PlainDataEncodingWalk = {
    readonly extensions: readonly PlainDataExtension[];
    readonly ancestors: Set<object>;
};

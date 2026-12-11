import type { PlainDataExtension } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";

/** What a call to `PlainDataCodec` may state about the value it is given. */
export type PlainDataCodecOptions = {
    /**
     * What every path in a refusal starts with, such as `payload` in
     * `payload.user.tags[2]`. `value` when omitted.
     */
    readonly rootPath?: string;

    /** The extensions asked about each object, in order. None when omitted. */
    readonly extensions?: readonly PlainDataExtension[];
};

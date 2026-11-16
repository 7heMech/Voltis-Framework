import type { PlainDataClaim } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataClaim";
import type { PlainDataRestoration } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRestoration";

/**
 * How a module tells `PlainDataCodec` about objects of its own: ones
 * that may travel as tagged text and be rebuilt, and ones that must
 * never travel.
 *
 * The codec asks every extension about each object before it applies its
 * own rules, in the order the extensions were given, and nothing else
 * reads the object first. An extension that refuses objects which must
 * not be read at all therefore goes first.
 */
export interface PlainDataExtension
{
    /** Says whether `value` is one of the extension's objects, and what becomes of it. */
    claim(value: object): PlainDataClaim;

    /**
     * Rebuilds the value `text` was written from, when `tag` is one of the
     * extension's. It throws when the text cannot be read, and the codec
     * reports that as a malformed tagged value.
     */
    restore(tag: string, text: string): PlainDataRestoration;
}

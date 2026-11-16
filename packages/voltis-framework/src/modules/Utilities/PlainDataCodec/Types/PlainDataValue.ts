/**
 * A value once `PlainDataCodec` has encoded it: plain JSON data, which
 * any store that holds JSON can carry. A value an extension tagged
 * travels as a small object holding its tag and its text.
 */
export type PlainDataValue =
    | null
    | boolean
    | number
    | string
    | readonly PlainDataValue[]
    | { readonly [key: string]: PlainDataValue };

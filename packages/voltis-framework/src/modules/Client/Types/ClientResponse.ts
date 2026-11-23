/**
 * A successful answer as the client hands it back: `ok` is `true`, its
 * `status` is from 200 to 299, and its body is `data`, parsed, as the
 * type the call names. An answer with no body, such as a `204`, has
 * `undefined` as its data.
 */
export type ClientResponse<DataType> = {
    readonly ok: true;
    readonly status: number;
    readonly data: DataType;
};

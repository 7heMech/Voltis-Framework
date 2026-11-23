/**
 * A successful answer as the client hands it back: its `status`, from
 * 200 to 299, and its body as `data`, parsed, as the type the call
 * names. An answer with no body, such as a `204`, has `undefined` as its
 * data.
 */
export type ClientResponse<DataType> = {
    readonly status: number;
    readonly data: DataType;
};

/**
 * The limits on the shape of a JSON request body, which the
 * `http.jsonBody` settings set: how deeply its arrays and objects may
 * nest, and how many values it may hold in all.
 */
export type JsonBodyLimits = {
    /** The most arrays and objects nested one inside another: `[[1]]` is 2, a lone number 0. */
    readonly maxDepth: number;

    /** The most values in the body, counting every array, object, string, number, boolean and null, the outermost included. */
    readonly maxValues: number;
};

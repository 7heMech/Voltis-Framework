/**
 * The parameters a link helper is given: a route's path parameters, or
 * the query string to put on a path. Each value is written as text.
 */
export type LinkParameters = Readonly<Record<string, string | number | boolean>>;

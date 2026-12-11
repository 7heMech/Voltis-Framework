// ---------------------------------------------------------------------------
// Client module: `voltis/client`
// ---------------------------------------------------------------------------
//
// The one part of the framework that runs in a browser. An application's
// front end imports it, so Vite bundles this source into the page and the
// front end's own type-check reads it. Every import in this module is
// relative and stays inside this folder, so nothing that needs the server
// can reach a page through it: the framework's `#voltis/*` imports lead to
// server code, and this module uses none.

// The client a page's scripts call the application with
export { VoltisClient } from "./VoltisClient";
export type { VoltisClientOptions } from "./Types/VoltisClientOptions";
export type { ClientRequestOptions } from "./Types/ClientRequestOptions";
export type { ClientPage, ClientPageElement } from "./Types/ClientPage";

// What a call hands back: a successful answer, or a refused input
export type { ClientResponse } from "./Types/ClientResponse";
export type { ClientValidationFailure } from "./Types/ClientValidationFailure";

// A page of rows as the server sends it, under the names voltis/pagination
// gives the same shapes on the server, which the browser's code cannot import
export type { PageMeta, KeysetPageLinks, PageEnvelope, LinkedPageEnvelope } from "./Types/PageEnvelope";
export type { OffsetPageMeta, OffsetPageLinks, OffsetPageEnvelope, LinkedOffsetPageEnvelope } from "./Types/OffsetPageEnvelope";

// What a failed validation gave, by field, and the paths it can give them under
export type { FieldErrors } from "./Types/FieldErrors";
export type { FieldErrorPath } from "./Types/FieldErrorPath";

// The errors the client raises, and their base
export { ClientError } from "./Errors/ClientError";
export { ValidationFailedError } from "./Errors/ValidationFailedError";
export { RequestFailedError } from "./Errors/RequestFailedError";
export { UnauthenticatedError } from "./Errors/UnauthenticatedError";
export { EmailUnverifiedError } from "./Errors/EmailUnverifiedError";
export { CrossOriginRequestError } from "./Errors/CrossOriginRequestError";
export { CsrfTokenUnavailableError } from "./Errors/CsrfTokenUnavailableError";
export { RedirectedRequestError } from "./Errors/RedirectedRequestError";
export { RequestTimedOutError } from "./Errors/RequestTimedOutError";

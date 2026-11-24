/**
 * What `voltis/client` is to an application's front-end type-check
 * (`tsconfig.resources.json`): the client itself. The check's `paths`
 * send every `voltis/*` import to this folder, so each path the
 * browser's code may import has a file here, and every other path
 * reaches `voltis-server-code-cannot-be-imported-by-browser-code.d.ts`.
 *
 * The files in this folder import relatively: the application's
 * type-check reads them, and it does not know the framework's
 * `@voltis` alias.
 */
export * from "../../../Client/main";

/**
 * What `voltis/client` is to an application's front-end type-check
 * (`tsconfig.resources.json`): the client itself. The check's `paths`
 * send every `voltis/*` import to this folder, so each path the
 * browser's code may import has a file here, and every other path
 * reaches `voltis-server-code-cannot-be-imported-by-browser-code.d.ts`.
 *
 * The files in this folder import relatively. A relative path names
 * the one file it leads to, so what each `voltis/*` path gives the
 * browser's code is plain to read here.
 */
export * from "../../../Client/main";

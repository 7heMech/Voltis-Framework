/**
 * What `voltis/client` is to an application's front-end type-check
 * (`tsconfig.resources.json`): the client itself. The check's `paths`
 * send every `voltis/*` import to this folder, so each path the
 * browser's code may import has a file here, and every other path
 * reaches `voltis-server-code-cannot-be-imported-by-browser-code.d.ts`.
 *
 * The files in this folder re-export through `#voltis/*`, the
 * package's own import path. In an installed package that path leads
 * to the declaration files, so an application's front-end type-check
 * reads the client's types and none of its source. In this repository,
 * which holds no declaration files, the same path leads to the source.
 */
export * from "#voltis/modules/Client/main";

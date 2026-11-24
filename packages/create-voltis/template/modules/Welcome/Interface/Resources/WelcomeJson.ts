/**
 * What GET /data/welcome answers with. The controller builds a value of
 * this type and the welcome page reads one, so the two cannot drift apart.
 *
 * The browser's code imports this file, so it is part of the browser's
 * code and imports nothing the server runs on. The front-end type-check
 * (`bun run typecheck:resources`) refuses an import of voltis/* here.
 */
export type WelcomeJson = {
    readonly applicationName: string;
    readonly environment: string;
};

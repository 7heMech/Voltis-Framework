import { createApplication } from "./bootstrap/App";

// The detached-server feature tests exercise this entry exactly the way
// `server:start` does: the launcher spawns `bun main.ts serve --detached
// --no-ansi` from the app root, so the entry must dispatch argv through the
// console channel — the same single-entry shape a create-voltis app ships.
// (The import above is relative rather than `@bootstrap/...` because the
// fixture is composed into a temp directory where no tsconfig alias exists.)
//
// runFromCommandLine owns boot, dispatch and the graceful shutdown, and a
// failed boot exits non-zero — so a broken fixture surfaces to the
// `server:start` launcher as a dead child, never as a silently detached
// process.
const application = createApplication(import.meta.dir);

process.exit(await application.runFromCommandLine());

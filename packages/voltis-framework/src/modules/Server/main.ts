// Public API of the Server module — the runtime that binds, drains, and records the HTTP
// listener. Deliberately small: the server is driven through `Application.run()`, so what
// userland needs from here is the typed error family those runs can throw, catchable around
// `app.run()` in `main.ts`.

// `ServerError` — the family base: one `instanceof ServerError` catch handles every server
// lifecycle failure below.
export { ServerError } from "@voltis/modules/Server/Errors/ServerError";

// `ServerAlreadyRunningError` — the single-instance guard's refusal: a live process already
// holds this app directory's instance lock. Carries `existingPid` and `pidFilePath`.
export { ServerAlreadyRunningError } from "@voltis/modules/Server/Errors/ServerAlreadyRunningError";

// `PortInUseError` — the bind refusal: the address could not be bound (held by a foreign
// process, an unassignable hostname, or a privileged port). Carries `hostname` and `port`,
// with the native bind error as `cause`.
export { PortInUseError } from "@voltis/modules/Server/Errors/PortInUseError";

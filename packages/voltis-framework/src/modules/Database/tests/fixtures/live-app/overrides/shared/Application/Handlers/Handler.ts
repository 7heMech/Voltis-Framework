// Composed over `live-app` as `shared/Application/Handlers/Handler.ts`.
import { Handler as FrameworkHandler } from "@voltis/modules/Application/main";

// The app-level base for action and query handlers, as a new app's
// shared tree declares it.
export abstract class Handler extends FrameworkHandler
{
}

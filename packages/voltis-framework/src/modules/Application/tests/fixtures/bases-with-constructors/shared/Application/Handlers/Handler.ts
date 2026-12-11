import { Handler as FrameworkHandler } from "#voltis/modules/Application/main";

// The app-level base for action and query handlers, as a new app's
// shared tree declares it: concrete handlers extend this, never the
// framework's Handler directly.
export abstract class Handler extends FrameworkHandler
{
}

import { Handler as FrameworkHandler } from 'voltis/application';

// The app-level base for action and query handlers: the class that
// carries out one action, or answers one query, declaring its own
// handle(). Concrete handlers extend this, never voltis/application's
// Handler directly, so app-wide handler conventions have one home;
// commit() and its siblings come with it.
export abstract class Handler extends FrameworkHandler
{
}

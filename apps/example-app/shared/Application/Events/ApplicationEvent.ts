import { ApplicationEvent as FrameworkApplicationEvent } from 'voltis/application';

// The app-level base for application events: what happened in the
// application, which other modules may listen to. Name each with an
// Event suffix (UserRegisteredEvent). Concrete events extend this, never
// voltis/application's ApplicationEvent directly, so app-wide event
// conventions have one home; the framework base stamps each event with
// an id and the instant it occurred.
export abstract class ApplicationEvent extends FrameworkApplicationEvent
{
}

import { ApplicationEvent as FrameworkApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";

// The app-level base for application events, as a new app's shared tree
// declares it: concrete events extend this, never the framework's
// ApplicationEvent directly.
export abstract class ApplicationEvent extends FrameworkApplicationEvent
{
}

// Composed over `minimal-app` as `shared/Application/Events/ApplicationEvent.ts`.
import { ApplicationEvent as FrameworkApplicationEvent } from "#voltis/modules/Application/main";

// The app-level base for application events, as a new app's shared tree
// declares it.
export abstract class ApplicationEvent extends FrameworkApplicationEvent
{
}

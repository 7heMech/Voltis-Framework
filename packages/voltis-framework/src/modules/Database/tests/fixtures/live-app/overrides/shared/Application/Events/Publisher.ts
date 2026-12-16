// Composed over `live-app` as `shared/Application/Events/Publisher.ts`.
import { Publisher as FrameworkPublisher } from "#voltis/modules/Application/main";

// The app-level base for publishers, as a new app's shared tree declares
// it.
export abstract class Publisher extends FrameworkPublisher
{
}

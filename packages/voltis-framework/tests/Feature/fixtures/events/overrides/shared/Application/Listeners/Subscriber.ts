// Composed over `minimal-app` as `shared/Application/Listeners/Subscriber.ts`.
import { Subscriber as FrameworkSubscriber } from "#voltis/modules/Application/main";

// The app-level base for subscribers, as a new app's shared tree declares
// it.
export abstract class Subscriber extends FrameworkSubscriber
{
}

// Composed over `minimal-app` as `shared/Application/Listeners/Listener.ts`.
import { Listener as FrameworkListener } from "@voltis/modules/Application/main";

// The app-level base for listeners, as a new app's shared tree declares
// it.
export abstract class Listener extends FrameworkListener
{
}

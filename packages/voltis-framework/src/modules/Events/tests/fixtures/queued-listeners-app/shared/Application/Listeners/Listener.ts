import { Listener as FrameworkListener } from "@voltis/modules/Application/Listener";

// The app-level base for listeners, as a new app's shared tree declares
// it: concrete listeners extend this, never the framework's Listener
// directly.
export abstract class Listener extends FrameworkListener
{
}

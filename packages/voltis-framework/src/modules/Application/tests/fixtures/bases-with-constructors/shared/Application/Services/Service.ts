import { Service as FrameworkService } from "@voltis/modules/Application/main";

// The app-level base for application services, as a new app's shared
// tree declares it: concrete services extend this, never the
// framework's Service directly.
export abstract class Service extends FrameworkService
{
}

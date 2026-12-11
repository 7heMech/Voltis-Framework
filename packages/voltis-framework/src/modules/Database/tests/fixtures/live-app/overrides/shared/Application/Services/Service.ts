// Composed over `live-app` as `shared/Application/Services/Service.ts`.
import { Service as FrameworkService } from "#voltis/modules/Application/main";

// The app-level base for application services, as a new app's shared
// tree declares it.
export abstract class Service extends FrameworkService
{
}

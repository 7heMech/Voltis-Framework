import { Service as FrameworkService } from 'voltis/application';

// The app-level base for application services: application-layer code
// that coordinates a use case's work, such as the state one request holds
// or orchestration several handlers share. Concrete services extend this,
// never voltis/application's Service directly, so app-wide service
// conventions have one home; commit() and its siblings come with it.
export abstract class Service extends FrameworkService
{
}

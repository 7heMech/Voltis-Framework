import { Publisher as FrameworkPublisher } from 'voltis/application';

// The app-level base for publishers: the class whose static publish()
// declares every domain event its module makes public, and the
// application event that publishes each. Concrete publishers extend
// this, never voltis/application's Publisher directly, so app-wide
// publisher conventions have one home.
export abstract class Publisher extends FrameworkPublisher
{
}

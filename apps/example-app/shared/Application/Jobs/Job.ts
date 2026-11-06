import { Job as FrameworkJob } from 'voltis/application';

// The app-level base for jobs: background work with its data in
// this.payload, declaring its own handle(). Concrete jobs extend this,
// never voltis/application's Job directly, so app-wide job conventions
// have one home; commit(), dispatch() and their siblings come with it.
export abstract class Job<PayloadType = null> extends FrameworkJob<PayloadType>
{
}

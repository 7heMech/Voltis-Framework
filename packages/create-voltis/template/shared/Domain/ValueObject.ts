import { ValueObject as FrameworkValueObject } from 'voltis/domain';

// The app-level extension point for value objects. Validate in a static
// create(); reconstitute() trusts stored data, so a rule added later never
// makes rows already stored unloadable.
export abstract class ValueObject<ValueType> extends FrameworkValueObject<ValueType>
{
}

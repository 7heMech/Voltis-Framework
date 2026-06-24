/**
 * Pure helper for composing dot-separated route names.
 *
 * A route's addressable full name is its group `namePrefix` joined to its own
 * `.name(...)` with a `.` separator. Group prefixes accumulate the same way
 * down nested groups (`admin` → `admin.users` → `admin.users.index`). Either
 * side may be null — a route with only a prefix and no own name is never
 * addressable, and a root-level named route has no prefix.
 */
export class RouteName
{
    public static merge(parentName: string | null, childName: string | null): string | null
    {
        if (parentName === null)
        {
            return childName;
        }

        if (childName === null)
        {
            return parentName;
        }

        return `${parentName}.${childName}`;
    }
}

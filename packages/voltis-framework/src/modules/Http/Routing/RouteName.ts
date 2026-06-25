import { InvalidRouteNameError } from "@voltis/modules/Http/Routing/Errors/InvalidRouteNameError";

/**
 * Helpers for route names — dot-separated identifiers used as reverse-routing
 * lookup keys.
 *
 * {@link merge} is a pure join: a route's addressable full name is its group
 * `namePrefix` joined to its own `.name(...)` with a `.` separator, accumulating
 * down nested groups (`admin` → `admin.users` → `admin.users.index`). Either side
 * may be null — a route with only a prefix and no own name is never addressable,
 * and a root-level named route has no prefix. `merge` deliberately does NOT
 * validate: it runs on the per-request resolve path, and the parts it joins were
 * already validated by {@link assertValid} when they were declared.
 *
 * {@link assertValid} is the registration-time gate that rejects a malformed
 * name before it can become an unreachable key.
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

    /**
     * Reject a malformed route name at the point it is declared (`.name(...)` or a
     * group's `name` option). A name must be one or more dot-separated segments,
     * each non-empty — so an empty string, a leading or trailing dot, or
     * consecutive dots (an empty segment) all throw {@link InvalidRouteNameError}.
     * Validating here means a bad name fails loud at boot rather than silently
     * becoming a key nothing can address.
     */
    public static assertValid(name: string): void
    {
        if (name.split(".").some((segment) => segment.length === 0))
        {
            throw new InvalidRouteNameError(name);
        }
    }
}

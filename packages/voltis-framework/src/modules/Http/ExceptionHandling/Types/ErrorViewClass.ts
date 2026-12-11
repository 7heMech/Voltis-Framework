import type { ErrorViewProps } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import type { ViewClassWithProps, ViewClassWithoutProps } from "#voltis/modules/View/Types/ViewClass";

/**
 * A view class an error page can be rendered with: one that takes the
 * error's props, or one that takes none and shows the same page for
 * every error it is mapped to.
 */
export type ErrorViewClass = ViewClassWithProps<ErrorViewProps> | ViewClassWithoutProps;

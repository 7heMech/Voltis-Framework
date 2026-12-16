import type { NoViewProps } from "#voltis/modules/View/Types/NoViewProps";
import type { View } from "#voltis/modules/View/View";

/**
 * A view class that is built with props: what `response.view()` takes
 * with the props beside it, so the two are checked against each other.
 */
export type ViewClassWithProps<PropsType extends object> = new (props: PropsType) => View<PropsType>;

/**
 * A view class that is built with no props.
 */
export type ViewClassWithoutProps = new () => View<NoViewProps>;

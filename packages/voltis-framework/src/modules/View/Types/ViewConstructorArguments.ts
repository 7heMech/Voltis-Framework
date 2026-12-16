import type { NoViewProps } from "#voltis/modules/View/Types/NoViewProps";

/**
 * The arguments a view's constructor takes: its props, which may be left
 * out only when the view declares none.
 */
export type ViewConstructorArguments<PropsType extends object> =
    [PropsType] extends [NoViewProps] ? [props?: PropsType] : [props: PropsType];

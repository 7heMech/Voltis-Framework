/**
 * How a link helper writes its link. A link is a path, such as
 * `/users/1`, unless `absolute` is `true`, when it is a full URL built
 * on the application's configured address, `app.url`.
 */
export type LinkOptions = {
    readonly absolute?: boolean;
};

export type PageRoute = {
    readonly path: string;
    readonly name?: string;
    readonly component: () => Promise<unknown>;
    readonly meta: {
        title: string;
        usesAuth?: boolean;
        requiresAuth?: boolean;
        requiresVerifiedEmail?: boolean;
    };
};

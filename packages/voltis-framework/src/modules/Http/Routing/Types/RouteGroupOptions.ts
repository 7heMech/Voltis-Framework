export type RouteGroupOptions<Prefix extends string = string> = {
    prefix?: Prefix;
    name?: string;
    domain?: string;
    subdomain?: string;
};

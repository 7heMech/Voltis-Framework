export type ApplicationOptions = {
    name?: string;
    environment?: string | "development" | "production";
    basePath: string;
    hostname?: string;
    port?: number;
};
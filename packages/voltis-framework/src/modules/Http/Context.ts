import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";

export class Context
{
    private readonly requestInstance: HttpRequest;
    private readonly responseInstance: HttpResponse;
    private readonly stateMap: Map<string, unknown>;

    private constructor(request: HttpRequest, response: HttpResponse)
    {
        this.requestInstance = request;
        this.responseInstance = response;
        this.stateMap = new Map<string, unknown>();
    }

    /**
     * Create a new Context from a Bun Request.
     *
     * Pass `remoteIp` when the socket address is available at the server level.
     * Omit or pass `null` in tests and contexts where it is unavailable.
     */
    public static create(bunRequest: Request, remoteIp: string | null = null): Context
    {
        const request = HttpRequest.fromBunRequest(bunRequest, remoteIp);
        const response = new HttpResponse();

        return new Context(request, response);
    }

    /**
     * Get the request instance
     */
    public get request(): HttpRequest
    {
        return this.requestInstance;
    }

    /**
     * Get the response instance
     */
    public get response(): HttpResponse
    {
        return this.responseInstance;
    }

    /**
     * Get the state map for sharing data across middleware
     */
    public get state(): Map<string, unknown>
    {
        return this.stateMap;
    }

    /**
     * Set a value in the state
     */
    public set<StateType>(key: string, value: StateType): void
    {
        this.stateMap.set(key, value);
    }

    /**
     * Get a value from the state
     */
    public get<StateType>(key: string): StateType | undefined
    {
        return this.stateMap.get(key) as StateType | undefined;
    }

    /**
     * Check if a key exists in the state
     */
    public has(key: string): boolean
    {
        return this.stateMap.has(key);
    }

    /**
     * Delete a value from the state
     */
    public delete(key: string): boolean
    {
        return this.stateMap.delete(key);
    }
}


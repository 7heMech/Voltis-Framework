import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ControllerExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { BadRequestException } from "@voltis/modules/Http/Exceptions/BadRequestException";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ConflictException } from "@voltis/modules/Http/Exceptions/ConflictException";
import { GoneException } from "@voltis/modules/Http/Exceptions/GoneException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { UnsupportedMediaTypeException } from "@voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import type { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export type ControllerExceptionHandlerConstructor = ServiceConstructor<ControllerExceptionHandler>;

export abstract class Controller
{
    protected static exceptionHandler?: ControllerExceptionHandlerConstructor;

    /**
     * Abort the request with any HTTP status code.
     *
     * Always produces `code: "http_exception"` in the JSON response body
     * regardless of which status code is passed. This is intentional —
     * `abort()` is a generic escape hatch. If the client needs a
     * meaningful machine-readable `code` field, throw the specific
     * exception class instead (e.g. `throw new ForbiddenException()` gives
     * `code: "forbidden"`).
     */
    protected abort(status: HttpStatus, message?: string): never
    {
        throw new HttpException(status, "http_exception", message);
    }

    protected notFound(message?: string): never
    {
        throw new NotFoundException(message);
    }

    protected badRequest(message?: string): never
    {
        throw new BadRequestException(message);
    }

    protected unauthorised(message?: string): never
    {
        throw new UnauthorisedException(message);
    }

    protected forbidden(message?: string): never
    {
        throw new ForbiddenException(message);
    }

    protected conflict(message?: string): never
    {
        throw new ConflictException(message);
    }

    protected gone(message?: string): never
    {
        throw new GoneException(message);
    }

    protected unsupportedMediaType(mediaType?: string, message?: string): never
    {
        throw new UnsupportedMediaTypeException(mediaType ?? null, message);
    }

    protected tooManyRequests(retryAfter?: number, message?: string): never
    {
        throw new TooManyRequestsException(retryAfter ?? null, message);
    }

    protected serviceUnavailable(retryAfter?: number, message?: string): never
    {
        throw new ServiceUnavailableException(retryAfter ?? null, message);
    }

    protected validationFailed(errors: Record<string, string[]>, message?: string): never
    {
        throw new ValidationException(errors, message);
    }
}

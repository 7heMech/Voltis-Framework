// Exception handling
export { ControllerExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
export { ExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandler";
export type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
export { ExceptionReport } from "@voltis/modules/Http/ExceptionHandling/ExceptionReport";

// HTTP exceptions
export { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
export { BadRequestException } from "@voltis/modules/Http/Exceptions/BadRequestException";
export { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
export { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
export { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
export { ConflictException } from "@voltis/modules/Http/Exceptions/ConflictException";
export { GoneException } from "@voltis/modules/Http/Exceptions/GoneException";
export { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
export { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
export { InternalServerErrorException } from "@voltis/modules/Http/Exceptions/InternalServerErrorException";
export { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";

// Core classes
export { HttpRequest } from "@voltis/modules/Http/HttpRequest";
export { HttpResponse } from "@voltis/modules/Http/HttpResponse";
export { Context } from "@voltis/modules/Http/Context";
export { HttpKernel } from "@voltis/modules/Http/HttpKernel";
export { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
export { Router } from "@voltis/modules/Http/Routing/Router";
export { RouteDefinitionBuilder } from "@voltis/modules/Http/Routing/RouteDefinitionBuilder";

// Controllers
export { Controller } from "@voltis/modules/Http/Controllers/Controller";
export {
    bindController,
    type ControllerDefinitionConstructor,
} from "@voltis/modules/Http/Controllers/ControllerBinder";

// Enums
export { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
export { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

// Middleware
export type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
export type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
export type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
export type {
    MiddlewareClass,
    MiddlewareReference,
    BoundMiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

// Middleware groups and aliases
export {
    defineMiddlewareGroups,
    HttpGroup,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
export type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
export { defineMiddlewareAliases } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
export type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
export type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";
export type { MiddlewareRegistrationContext } from "@voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";

// Routing
export type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
export type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
export type { RouteGroupOptions } from "@voltis/modules/Http/Routing/Types/RouteGroupOptions";

import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'relayforge:isPublic';

/** Marks a route as accessible without a bearer token (auth endpoints, health). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);

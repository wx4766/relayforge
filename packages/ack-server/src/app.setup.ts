import { HttpException, HttpStatus, ValidationPipe, type INestApplication } from '@nestjs/common';
import { ACK_API_PREFIX, ERROR_CODES } from '@relayforge/ack-api';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { requestIdMiddleware } from './common/request-id.middleware';
import { flattenValidationErrors } from './common/validation';

/** Shared HTTP pipeline configuration used by main.ts and in-process tests. */
function parseTrustProxy(raw: string | undefined): boolean | number | string {
  if (!raw || raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

export function configureAckServerApp(app: INestApplication): INestApplication {
  // Only trust X-Forwarded-For when explicitly configured (behind a trusted
  // reverse proxy). Default is off so clients cannot spoof their rate-limit IP.
  const expressApp = app as unknown as {
    set?: (key: string, value: unknown) => void;
    disable?: (key: string) => void;
  };
  if (typeof expressApp.disable === 'function') {
    // Do not advertise the framework stack in responses (D3 hardening C4).
    expressApp.disable('x-powered-by');
  }
  if (typeof expressApp.set === 'function') {
    expressApp.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  }
  app.setGlobalPrefix(ACK_API_PREFIX);
  app.use(requestIdMiddleware);
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        new HttpException(
          {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Request validation failed',
            details: { issues: flattenValidationErrors(errors) },
          },
          HttpStatus.BAD_REQUEST,
        ),
    }),
  );
  app.enableShutdownHooks();
  return app;
}

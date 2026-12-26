import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { isSensitiveKey, sanitizeText } from '../logging/redact';
import { telemetryEnabled } from './telemetry-enabled';

const LOG_FIELDS = 'log_fields';
const MAX_VALUE = 100;

interface ApprovedFields {
  // Top-level fields of the body (of the query string on a GET).
  request?: string[];
  response?: string[];
}

/**
 * Approves fields of a route's request/response for logging. Routes without
 * it, and every field not named, are never logged. Naming a sensitive field
 * (pin, phoneNumber, accountNumber…) stops the service from starting.
 */
export function LogFields(fields: ApprovedFields) {
  const bad = [...(fields.request ?? []), ...(fields.response ?? [])].filter(
    isSensitiveKey,
  );
  if (bad.length) {
    throw new Error(`LogFields: sensitive field(s) ${bad.join(', ')}`);
  }
  return SetMetadata(LOG_FIELDS, fields);
}

// Plain values only: a nested object could carry anything. Text is still
// sanitised, since a caller can put anything in an approved field.
function pick(source: unknown, names: string[] = []) {
  if (!source || typeof source !== 'object') return {};
  const values = source as Record<string, unknown>;
  const picked: Record<string, string | number | boolean | null> = {};
  for (const name of names) {
    const value = values[name];
    if (typeof value === 'string') {
      picked[name] = sanitizeText(value).slice(0, MAX_VALUE);
    } else if (
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      picked[name] = value;
    }
  }
  return picked;
}

function describeError(err: unknown) {
  // Anything else is a server fault, which HttpExceptionFilter reports.
  if (!(err instanceof HttpException)) return { statusCode: 500 };
  const body = err.getResponse();
  const message =
    typeof body === 'string' ? body : (body as { message?: unknown }).message;
  return {
    statusCode: err.getStatus(),
    message: sanitizeText([message].flat().join('; ')).slice(0, 300),
  };
}

@Injectable()
export class LogFieldsInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Exchange');
  private readonly reflector = new Reflector();

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const fields = this.reflector.get<ApprovedFields | undefined>(
      LOG_FIELDS,
      context.getHandler(),
    );
    if (!fields || !telemetryEnabled()) return next.handle();

    const req = context.switchToHttp().getRequest<Request>();
    const base = {
      msg: `${context.getClass().name}.${context.getHandler().name}`,
      // Copied now: the handler may change the body.
      request: pick(
        req.method === 'GET' ? req.query : req.body,
        fields.request,
      ),
    };
    return next.handle().pipe(
      tap({
        next: (response) =>
          this.logger.log({
            ...base,
            response: pick(response, fields.response),
          }),
        error: (err) =>
          this.logger.warn({ ...base, failure: describeError(err) }),
      }),
    );
  }
}

import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

export const REQUEST_ID_HEADER = "x-request-id";

const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SENSITIVE_LOG_KEY = /(authorization|cookie)/i;

export type ServerLogLevel = "info" | "warn" | "error";

export interface ServerLogContext {
  requestId: string;
  route: string;
  durationMs?: number;
}

export function createRequestId(): string {
  return randomUUID();
}

export function getOrCreateRequestId(request: Request): string {
  const incoming = request.headers.get(REQUEST_ID_HEADER);
  const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : createRequestId();

  if (requestId !== incoming) {
    try {
      request.headers.set(REQUEST_ID_HEADER, requestId);
    } catch {
      // Responses can still carry the generated ID when the request headers are immutable.
    }
  }

  return requestId;
}

function redactLogValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactLogValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        SENSITIVE_LOG_KEY.test(key) ? "[REDACTED]" : redactLogValue(nested),
      ]),
    );
  }
  return value;
}

export function errorLogDetails(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const extraFields = Object.fromEntries(Object.entries(error));
    return redactLogValue({
      ...extraFields,
      name: error.name,
      message: error.message,
      stack: error.stack,
    }) as Record<string, unknown>;
  }

  return { value: String(error) };
}

export function logServerEvent(
  level: ServerLogLevel,
  msg: string,
  context: ServerLogContext,
  details: Record<string, unknown> = {},
): void {
  const safeDetails = redactLogValue(details) as Record<string, unknown>;
  const entry = {
    ...safeDetails,
    level,
    msg,
    requestId: context.requestId,
    route: context.route,
    ...(context.durationMs === undefined
      ? {}
      : { durationMs: Math.max(0, Math.round(context.durationMs)) }),
  };
  const line = JSON.stringify(entry);

  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

export function withRequestLogging(
  route: string,
  handler: () => Response | Promise<Response>,
): (request: Request) => Promise<Response>;
export function withRequestLogging<RequestType extends Request, Args extends unknown[]>(
  route: string,
  handler: (request: RequestType, ...args: Args) => Response | Promise<Response>,
): (request: RequestType, ...args: Args) => Promise<Response>;
export function withRequestLogging(
  route: string,
  handler:
    | (() => Response | Promise<Response>)
    | ((request: Request, ...args: unknown[]) => Response | Promise<Response>),
): (request: Request, ...args: unknown[]) => Promise<Response> {
  return async (incomingRequest, ...args) => {
    const requestId = getOrCreateRequestId(incomingRequest);
    const request = requestId === incomingRequest.headers.get(REQUEST_ID_HEADER)
      ? incomingRequest
      : cloneRequestWithId(incomingRequest, requestId);
    const startedAt = performance.now();
    let status = 500;
    let thrownError: unknown;

    try {
      const invoke = handler as (...handlerArgs: unknown[]) => Response | Promise<Response>;
      const response = await (handler.length === 0
        ? invoke()
        : invoke(request, ...args));
      status = response.status;
      response.headers.set(REQUEST_ID_HEADER, requestId);
      return response;
    } catch (error) {
      thrownError = error;
      throw error;
    } finally {
      logServerEvent(status >= 500 ? "error" : "info", "API request", {
        requestId,
        route,
        durationMs: performance.now() - startedAt,
      }, {
        method: incomingRequest.method,
        status,
        ...(thrownError === undefined ? {} : { error: errorLogDetails(thrownError) }),
      });
    }
  };
}

function cloneRequestWithId<RequestType extends Request>(
  request: RequestType,
  requestId: string,
): RequestType {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_ID_HEADER, requestId);
  const clone = request instanceof NextRequest
    ? new NextRequest(request, { headers })
    : new Request(request, { headers });
  return clone as RequestType;
}

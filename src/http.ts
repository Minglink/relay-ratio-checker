import type { HttpJsonResponse } from "./types.js";

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: string
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function endpointUrl(baseUrl: string, path: string): string {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const requestedPath = path.startsWith("/") ? path : `/${path}`;
  const adjustedPath = basePath.endsWith("/v1") && requestedPath.startsWith("/v1/")
    ? requestedPath.slice(3)
    : requestedPath;
  base.pathname = `${basePath}${adjustedPath}`.replace(/\/+/g, "/");
  base.search = "";
  base.hash = "";
  return base.toString();
}

export function authHeaders(apiKey?: string, headerName = "Authorization"): Record<string, string> {
  if (!apiKey) return {};
  return { [headerName]: headerName.toLowerCase() === "authorization" ? `Bearer ${apiKey}` : apiKey };
}

export async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = 15_000
): Promise<HttpJsonResponse<T>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers ?? {})
      }
    });
    const text = await response.text();
    let data: T;
    try {
      data = text ? JSON.parse(text) as T : {} as T;
    } catch {
      throw new HttpError(`endpoint returned non-JSON data (${response.status})`, response.status, text.slice(0, 500));
    }
    if (!response.ok) {
      throw new HttpError(`endpoint returned HTTP ${response.status}`, response.status, text.slice(0, 500));
    }
    return { status: response.status, headers: response.headers, data };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new HttpError(`request timed out after ${timeoutMs}ms`);
    }
    throw new HttpError(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timeout);
  }
}

export function valueAtPath(value: unknown, path: string): unknown {
  if (!path) return value;
  return path.split(".").reduce<unknown>((current, key) => {
    if (!current || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[key];
  }, value);
}

export function firstNumber(value: unknown, paths: string[]): number | undefined {
  for (const path of paths) {
    const candidate = valueAtPath(value, path);
    if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
    if (typeof candidate === "string" && candidate.trim() !== "" && Number.isFinite(Number(candidate))) {
      return Number(candidate);
    }
  }
  return undefined;
}

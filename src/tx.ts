// HTTP client for a FHIR R4 terminology server (fhir-terminology-service). Only ever calls the configured base URL.

export const TIMEOUT_MS = 10_000;

/** The backend could not answer: unreachable, timed out, 5xx or not FHIR JSON. Reported to the model as isError. */
export class BackendError extends Error {}

/** The backend refused the request (400/422): reported to the model as isError with the server's message. */
export class RequestError extends Error {}

export interface FhirResponse {
  status: number;
  body: any;
}

export interface Source {
  codeSystem: string;
  version: string | null;
}

export class TxClient {
  private readonly base: URL;
  private readonly versions = new Map<string, Source | null>();

  constructor(baseUrl: string) {
    this.base = new URL(baseUrl.endsWith("/") ? baseUrl : baseUrl + "/");
    if (this.base.protocol !== "http:" && this.base.protocol !== "https:") throw new Error(`Not an http(s) URL: ${baseUrl}`);
  }

  get baseUrl(): string {
    return this.base.href;
  }

  /** GET {base}/{path}?params. Returns 200 and 404 answers; throws for everything else. */
  async get(path: string, params: Record<string, string | number | boolean | undefined>): Promise<FhirResponse> {
    const url = new URL(path, this.base);
    if (url.origin !== this.base.origin || !url.pathname.startsWith(this.base.pathname)) throw new Error(`Refusing to leave ${this.base.href}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, { headers: { Accept: "application/fhir+json" }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      text = await res.text();
    } catch (e) {
      throw new BackendError(`Terminology server at ${this.base.href} not reachable: ${(e as Error).message}`);
    }
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      throw new BackendError(`Terminology server answered HTTP ${res.status} without FHIR JSON`);
    }
    if (res.status === 200 || res.status === 404) return { status: res.status, body };
    if (res.status === 400 || res.status === 422) throw new RequestError(outcomeText(body) ?? `HTTP ${res.status}`);
    throw new BackendError(`Terminology server answered HTTP ${res.status}: ${outcomeText(body) ?? "no details"}`);
  }

  /** URL and version of a served CodeSystem, or null when the server does not serve it. Cached per process. */
  async codeSystem(system: string): Promise<Source | null> {
    if (this.versions.has(system)) return this.versions.get(system)!;
    const { body } = await this.get("CodeSystem", { url: system });
    // a search always answers a Bundle; anything else means FHIR_TX_URL does not point at a FHIR base
    if (body?.resourceType !== "Bundle") throw new BackendError(`${this.base.href} did not answer a CodeSystem search with a Bundle; is FHIR_TX_URL the FHIR base?`);
    const cs = body?.entry?.[0]?.resource;
    const source = cs ? { codeSystem: cs.url ?? system, version: cs.version ?? null } : null;
    this.versions.set(system, source);
    return source;
  }
}

export function outcomeText(body: any): string | undefined {
  if (body?.resourceType !== "OperationOutcome") return undefined;
  return body.issue?.map((i: any) => i.diagnostics ?? i.details?.text).filter(Boolean).join("; ") || undefined;
}

/** Parameters.parameter[name] as a primitive value. */
export function param(body: any, name: string): any {
  const p = body?.parameter?.find((x: any) => x.name === name);
  if (!p) return undefined;
  const key = Object.keys(p).find((k) => k.startsWith("value"));
  return key ? p[key] : undefined;
}

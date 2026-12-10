// Tool results: structured content plus its JSON as text (spec 2026-07-28, "Structured Content").
import { BackendError, RequestError } from "./tx.ts";

export function ok<T extends Record<string, unknown>>(data: T) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data };
}

export function fail(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

/** Turns backend failures into tool execution errors (isError) the model can read; anything else is a bug and is reported generically. */
export function safely<A extends unknown[], R>(handler: (...args: A) => Promise<R>) {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (e) {
      if (e instanceof BackendError) return fail(`${e.message}. No code was checked; do not answer with an unchecked code.`);
      if (e instanceof RequestError) return fail(`The terminology server refused the request: ${e.message}`);
      console.error(e);
      return fail("Internal error in fhir-coding-mcp; see its log.");
    }
  };
}

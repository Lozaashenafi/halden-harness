import { z } from "zod";

export type Request = { system: string; input: unknown; signal: AbortSignal; timeoutMs: number };
export function requestTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.MODEL_REQUEST_TIMEOUT_MS?.trim();
  if (!raw) return 20000;
  if (!/^\d+$/.test(raw)) throw new ModelFailure("configuration");
  const ms = Number(raw);
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 3600000)
    throw new ModelFailure("configuration");
  return ms;
}
export const metadata = z.object({
  requestId: z.string().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  // Safe provider diagnostics only; never store raw model output.
  stopReason: z.string().max(64).optional(),
  outputParse: z.enum(["json", "invalid_json", "truncated"]).optional(),
  // Sanitized by the workflow before persistence; lets malformed structured
  // responses remain diagnosable without retaining credentials or raw headers.
  outputPreview: z.string().max(8000).optional(),
});
export interface Provider {
  readonly metered?: boolean;
  readonly model: string;
  generate(request: Request): Promise<{ output: unknown; meta?: z.infer<typeof metadata> }>;
}
export class ModelFailure extends Error {
  readonly diagnostic?: string;
  constructor(
    readonly code: "timeout" | "cancelled" | "invalid" | "transport" | "configuration" | "budget",
    diagnostic?: string,
  ) {
    const safeDiagnostic = diagnostic?.slice(0, 160);
    super("Model " + code + (safeDiagnostic ? ": " + safeDiagnostic : ""));
    this.diagnostic = safeDiagnostic;
  }
}
const transportAttempts = 3;
const transportRetryDelayMs = 250;
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

// A network blip must not fail a whole build. Transport failures are the only
// ones retried: timeouts, cancellation and invalid output are not repeated.
export async function invoke(provider: Provider, request: Request) {
  if (request.signal.aborted) throw new ModelFailure("cancelled");
  if (!(request.timeoutMs > 0)) throw new ModelFailure("timeout");
  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return await invokeOnce(provider, request);
    } catch (error) {
      const transport = error instanceof ModelFailure && error.code === "transport";
      const remaining = request.timeoutMs - (Date.now() - started);
      if (!transport || attempt >= transportAttempts || request.signal.aborted) throw error;
      if (remaining <= transportRetryDelayMs * attempt) throw error;
      await pause(transportRetryDelayMs * attempt, request.signal);
    }
  }
}

async function invokeOnce(provider: Provider, request: Request) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), Math.ceil(request.timeoutMs));
  const signal = AbortSignal.any([request.signal, timeout.signal]);
  let abort!: () => void;
  try {
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(new ModelFailure(request.signal.aborted ? "cancelled" : "timeout"));
      signal.addEventListener("abort", abort, { once: true });
    });
    return await Promise.race([stopped, provider.generate({ ...request, signal })]);
  } catch (e) {
    if (signal.aborted) throw new ModelFailure(request.signal.aborted ? "cancelled" : "timeout");
    if (e instanceof ModelFailure) throw e;
    throw new ModelFailure("transport");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
export class ScriptedProvider implements Provider {
  readonly metered = false;
  readonly model = "scripted-fixture";
  constructor(private script: (input: any) => unknown) {}
  async generate({ input }: Request) {
    return { output: await this.script(input) };
  }
}

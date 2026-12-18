import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Provider, Request } from "./provider.js";

export type BudgetLane = "internal" | "external";
type Reservation = {
  id: string;
  lane: BudgetLane;
  model: string;
  stage: string;
  ceilingMicros: string;
  reservedAt: string;
  reportedCostMicros?: string;
  inputTokens?: number;
  outputTokens?: number;
};
type Ledger = {
  schemaVersion: 1;
  limitsMicros: { total: string; internal: string; external: string };
  legacyReservedMicros: { internal: string; external: string };
  reservations: Reservation[];
  blocked?: string;
};

const micros = (value: string) => {
  if (!/^\d{1,6}(?:\.\d{1,6})?$/.test(value)) throw new Error("Invalid combined model budget amount");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
};
const atomicWrite = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(temp, file);
};

/** Persistent, conservative shared ledger for paid internal and external calls.
 * A reservation is never refunded: interrupted requests can have uncertain outcomes.
 * The file lock intentionally fails closed; an abandoned lock requires operator review.
 */
export class IntegrationBudget {
  readonly file: string;
  readonly #limits: Ledger["limitsMicros"];
  readonly #legacy: { internal: string; external: string };
  constructor(file: string, limits = { totalUsd: "50.00", internalUsd: "40.00", externalUsd: "10.00" }, legacyReservedUsd = { internal: "0", external: "0" }) {
    this.file = path.resolve(file);
    this.#limits = {
      total: String(micros(limits.totalUsd)),
      internal: String(micros(limits.internalUsd)),
      external: String(micros(limits.externalUsd)),
    };
    this.#legacy = {
      internal: String(micros(legacyReservedUsd.internal)),
      external: String(micros(legacyReservedUsd.external)),
    };
    if (BigInt(this.#limits.internal) + BigInt(this.#limits.external) > BigInt(this.#limits.total))
      throw new Error("Combined budget lane limits exceed total limit");
  }

  private withLock<T>(fn: () => T): T {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const lock = `${this.file}.lock`;
    let fd: number;
    try { fd = fs.openSync(lock, "wx", 0o600); }
    catch { throw new Error("Combined model budget is locked; inspect the prior integration before retrying"); }
    try { fs.writeSync(fd, `${process.pid}\n`); return fn(); }
    finally { fs.closeSync(fd); fs.unlinkSync(lock); }
  }

  private read(): Ledger {
    if (!fs.existsSync(this.file)) return {
      schemaVersion: 1,
      limitsMicros: this.#limits,
      legacyReservedMicros: this.#legacy,
      reservations: [],
    };
    const value = JSON.parse(fs.readFileSync(this.file, "utf8")) as Ledger;
    if (value.schemaVersion !== 1 || JSON.stringify(value.limitsMicros) !== JSON.stringify(this.#limits) || !Array.isArray(value.reservations))
      throw new Error("Combined model budget ledger is invalid or configured with different limits");
    return value;
  }

  reserve(lane: BudgetLane, amount: string, model: string, stage: string): string {
    const cap = micros(amount);
    if (cap <= 0n || !model.trim() || !stage.trim()) throw new Error("Invalid model request reservation");
    return this.withLock(() => {
      const data = this.read();
      if (data.blocked) throw new Error("Combined model budget is blocked: " + data.blocked);
      const used = (key: BudgetLane) => BigInt(data.legacyReservedMicros[key]) + data.reservations
        .filter((row) => row.lane === key)
        .reduce((sum, row) => sum + BigInt(row.ceilingMicros), 0n);
      const totalUsed = used("internal") + used("external");
      if (used(lane) + cap > BigInt(this.#limits[lane]) || totalUsed + cap > BigInt(this.#limits.total))
        throw new Error("Combined model budget exhausted; request was not dispatched");
      const id = randomUUID();
      data.reservations.push({ id, lane, model, stage, ceilingMicros: String(cap), reservedAt: new Date().toISOString() });
      atomicWrite(this.file, data);
      return id;
    });
  }

  record(id: string, usage: { costUsd?: number; inputTokens?: number; outputTokens?: number }) {
    return this.withLock(() => {
      const data = this.read();
      const row = data.reservations.find((entry) => entry.id === id);
      if (!row) throw new Error("Unknown combined budget reservation");
      if (usage.costUsd !== undefined) {
        if (!Number.isFinite(usage.costUsd) || usage.costUsd < 0) throw new Error("Invalid provider cost report");
        const scaled = Math.ceil(usage.costUsd * 1_000_000);
        if (!Number.isSafeInteger(scaled)) throw new Error("Provider cost report exceeds accounting range");
        const reported = BigInt(scaled);
        row.reportedCostMicros = String(reported);
        if (reported > BigInt(row.ceilingMicros)) data.blocked = "Provider-reported charge exceeded the reserved request ceiling";
      }
      if (usage.inputTokens !== undefined) row.inputTokens = usage.inputTokens;
      if (usage.outputTokens !== undefined) row.outputTokens = usage.outputTokens;
      atomicWrite(this.file, data);
      if (data.blocked) throw new Error("Combined model budget blocked after provider-reported overage");
    });
  }

  snapshot() {
    const data = this.read();
    const reserved = (lane: BudgetLane) => BigInt(data.legacyReservedMicros[lane]) + data.reservations
      .filter((row) => row.lane === lane).reduce((sum, row) => sum + BigInt(row.ceilingMicros), 0n);
    const reported = (lane: BudgetLane) => data.reservations
      .filter((row) => row.lane === lane && row.reportedCostMicros !== undefined)
      .reduce((sum, row) => sum + BigInt(row.reportedCostMicros!), 0n);
    const dollars = (value: bigint) => `${value / 1_000_000n}.${String(value % 1_000_000n).padStart(6, "0")}`;
    return {
      limitsUsd: { total: dollars(BigInt(data.limitsMicros.total)), internal: dollars(BigInt(data.limitsMicros.internal)), external: dollars(BigInt(data.limitsMicros.external)) },
      reservedUsd: { total: dollars(reserved("internal") + reserved("external")), internal: dollars(reserved("internal")), external: dollars(reserved("external")) },
      providerReportedUsd: { internal: dollars(reported("internal")), external: dollars(reported("external")) },
      legacyReservedUsd: { ...data.legacyReservedMicros, internal: dollars(BigInt(data.legacyReservedMicros.internal)), external: dollars(BigInt(data.legacyReservedMicros.external)) },
      requests: data.reservations.length,
      blocked: data.blocked ?? null,
    };
  }
}

export class BudgetedProvider implements Provider {
  readonly metered = true;
  constructor(
    private provider: Provider,
    private ledger: IntegrationBudget,
    private ceilingUsd: string,
    private maxOutputTokens: number,
    private lane: BudgetLane = "internal",
  ) {}
  get model() { return this.provider.model; }
  async generate(request: Request) {
    if (this.model !== "claude-sonnet-5-5" || !Number.isSafeInteger(this.maxOutputTokens) || this.maxOutputTokens < 1 || this.maxOutputTokens > 32768)
      throw new Error("No verified request pricing bound for the configured Claude model");
    if (request.signal.aborted) throw new Error("Model request cancelled before reservation");
    let input: string;
    try { input = JSON.stringify(request.input); } catch { throw new Error("Model request cannot be priced safely"); }
    const wireBound = JSON.stringify({
      model: this.model,
      max_tokens: this.maxOutputTokens,
      system: request.system + " Return one JSON object only. Do not include markdown fences or extra text.",
      messages: [{ role: "user", content: input }],
    });
    const inputBytes = Buffer.byteLength(wireBound);
    if (inputBytes > 256 * 1024) throw new Error("Model request exceeds the enforced Anthropic payload bound");
    // Current reviewed Claude Sonnet 5.5 rates: $2/M input and $10/M output.
    // Serialized request bytes upper-bound input tokens; max_tokens bounds output.
    // The 10% + $0.005 margin covers message framing and integer rounding.
    const rawUsd = (inputBytes * 2 + this.maxOutputTokens * 10) / 1_000_000;
    const ceiling = (Math.ceil((rawUsd * 1.1 + 0.005) * 1_000_000) / 1_000_000).toFixed(6);
    if (Number(ceiling) > Number(this.ceilingUsd)) throw new Error("Model request cannot fit the configured per-request cost ceiling");
    const reservation = this.ledger.reserve(this.lane, ceiling, this.model, "internal-model-dispatch");
    if (request.signal.aborted) throw new Error("Model request cancelled after reservation; reservation retained");
    const response = await this.provider.generate(request);
    if (response.meta) this.ledger.record(reservation, {
      costUsd: response.meta.costUsd,
      inputTokens: response.meta.inputTokens,
      outputTokens: response.meta.outputTokens,
    });
    return response;
  }
}

import fs from "node:fs";
import path from "node:path";

const STORE_FILE_NAME = "products.json";
const STORE_VERSION = 1;

/**
 * Serializable policy configuration for one released product version.
 * The same shape is persisted, so a restart keeps the exact live rules.
 */
export type PolicyConfig = {
  name: string;
  approvalLimit: number;
  defaultWindowDays: number;
  creditBonusRate: number;
  holidayWindow?: {
    start: string;
    end: string;
    days: number;
  };
};

export type VersionConfig = {
  version: string;
  policy: PolicyConfig;
  created_at: string;
};

export type ProductRecord = {
  product_id: string;
  versions: Record<string, VersionConfig>;
  live_version?: string;
};

type ProductStoreFile = {
  version: number;
  products: Record<string, ProductRecord>;
};

export type LiveProductStoreOptions = {
  storageDir: string;
  now?: () => Date;
};

function basePolicy(): PolicyConfig {
  return {
    name: "base",
    approvalLimit: 250,
    defaultWindowDays: 30,
    creditBonusRate: 0,
  };
}

function holidayPolicy(): PolicyConfig {
  return {
    name: "holiday",
    approvalLimit: 150,
    defaultWindowDays: 30,
    creditBonusRate: 0.1,
    holidayWindow: {
      start: "2026-11-15T00:00:00.000Z",
      end: "2026-12-31T23:59:59.999Z",
      days: 45,
    },
  };
}

export const createBasePolicy = basePolicy;
export const createHolidayPolicy = holidayPolicy;

function isValidPolicyConfig(value: unknown): value is PolicyConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const policy = value as Partial<PolicyConfig>;

  if (
    typeof policy.name !== "string" ||
    policy.name.length === 0 ||
    typeof policy.approvalLimit !== "number" ||
    !Number.isFinite(policy.approvalLimit) ||
    policy.approvalLimit < 0 ||
    typeof policy.defaultWindowDays !== "number" ||
    !Number.isFinite(policy.defaultWindowDays) ||
    policy.defaultWindowDays <= 0 ||
    typeof policy.creditBonusRate !== "number" ||
    !Number.isFinite(policy.creditBonusRate) ||
    policy.creditBonusRate < 0
  ) {
    return false;
  }

  if (policy.holidayWindow !== undefined) {
    const window = policy.holidayWindow;
    if (
      !window ||
      typeof window !== "object" ||
      typeof window.start !== "string" ||
      typeof window.end !== "string" ||
      !Number.isFinite(Date.parse(window.start)) ||
      !Number.isFinite(Date.parse(window.end)) ||
      typeof window.days !== "number" ||
      !Number.isFinite(window.days) ||
      window.days <= 0
    ) {
      return false;
    }
  }

  return true;
}

function isValidProductRecord(value: unknown): value is ProductRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const record = value as Partial<ProductRecord>;
  if (
    typeof record.product_id !== "string" ||
    record.product_id.length === 0 ||
    !record.versions ||
    typeof record.versions !== "object" ||
    Array.isArray(record.versions)
  ) {
    return false;
  }

  if (record.live_version !== undefined && typeof record.live_version !== "string") {
    return false;
  }

  for (const [version, config] of Object.entries(record.versions)) {
    if (
      version.length === 0 ||
      !config ||
      typeof config !== "object" ||
      typeof config.version !== "string" ||
      config.version !== version ||
      typeof config.created_at !== "string" ||
      !isValidPolicyConfig(config.policy)
    ) {
      return false;
    }
  }

  return true;
}

/** Compute the refund window for an order delivery date. */
export function windowDaysForPolicy(policy: PolicyConfig, deliveredAt: string): number {
  const deliveredMs = Date.parse(deliveredAt);

  if (
    policy.holidayWindow &&
    Number.isFinite(deliveredMs) &&
    deliveredMs >= Date.parse(policy.holidayWindow.start) &&
    deliveredMs <= Date.parse(policy.holidayWindow.end)
  ) {
    return policy.holidayWindow.days;
  }

  return policy.defaultWindowDays;
}

/** Check that a policy configuration is internally sane before release. */
export function validatePolicyConfig(policy: PolicyConfig): void {
  if (!isValidPolicyConfig(policy)) {
    throw new Error("Policy configuration is not valid.");
  }

  if (policy.approvalLimit < 0) {
    throw new Error("Policy approval limit must be non-negative.");
  }

  if (policy.defaultWindowDays <= 0) {
    throw new Error("Policy return window must be positive.");
  }
}

function parseMonthDay(value: string): { month: number; day: number } | null {
  const match = value.match(/([A-Za-z]+)\s+(\d{1,2})/);
  if (!match) {
    return null;
  }

  const monthNames = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
  ];
  const monthIndex = monthNames.indexOf(match[1]!.toLowerCase());
  const day = Number(match[2]);

  if (monthIndex < 0 || !Number.isInteger(day) || day < 1 || day > 31) {
    return null;
  }

  return { month: monthIndex, day };
}

function utcBoundary(year: number, month: number, day: number, endOfDay: boolean): string | null {
  const date = new Date(
    Date.UTC(
      year,
      month,
      day,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0,
    ),
  );

  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Build the next policy from the current policy and a change request.
 *
 * The parser understands the value patterns used by Halden Trail change
 * requests: return window, approval limit, a credit bonus and an optional
 * delivery-date range. Unknown text keeps the current rules.
 */
export function deriveChangePolicy(
  current: PolicyConfig,
  requestText: string,
  virtualNow: string,
): PolicyConfig {
  const next: PolicyConfig = structuredClone(current);
  const lower = requestText.toLowerCase();
  let recognized = false;

  const approvalMatch =
    requestText.match(/approval\s+limit[^$0-9]{0,40}\$?\s*(\d+(?:\.\d+)?)/i) ??
    requestText.match(/limit\s+(?:drops|falls|goes)\s+to\s+\$?\s*(\d+(?:\.\d+)?)/i);

  if (approvalMatch) {
    const value = Number(approvalMatch[1]);
    if (Number.isFinite(value) && value >= 0) {
      next.approvalLimit = value;
      recognized = true;
    }
  }

  const bonusMatch =
    requestText.match(/(\d+(?:\.\d+)?)%\s*(?:credit\s*)?bonus/i) ??
    requestText.match(/bonus[^%0-9]{0,30}(\d+(?:\.\d+)?)\s*%/i);

  if (bonusMatch) {
    const percent = Number(bonusMatch[1]);
    if (Number.isFinite(percent) && percent >= 0) {
      next.creditBonusRate = percent / 100;
      recognized = true;
    }
  }

  const windowMatch =
    requestText.match(/get\s+(\d+)\s+days/i) ??
    requestText.match(/(\d+)\s+days\s+for\s+a\s+full\s+refund/i);

  if (windowMatch) {
    const days = Number(windowMatch[1]);
    if (Number.isFinite(days) && days > 0) {
      recognized = true;
      next.defaultWindowDays = days;

      const rangeMatch = requestText.match(
        /delivered\s+from\s+([A-Za-z]+\s+\d{1,2})\s+to\s+([A-Za-z]+\s+\d{1,2})/i,
      );

      if (rangeMatch) {
        const startPart = parseMonthDay(rangeMatch[1]!);
        const endPart = parseMonthDay(rangeMatch[2]!);
        const nowYear = Number.isFinite(Date.parse(virtualNow))
          ? new Date(virtualNow).getUTCFullYear()
          : new Date().getUTCFullYear();

        if (startPart && endPart) {
          let endYear = nowYear;
          if (endPart.month < startPart.month) {
            endYear += 1;
          }

          const start = utcBoundary(nowYear, startPart.month, startPart.day, false);
          const end = utcBoundary(endYear, endPart.month, endPart.day, true);

          if (start && end) {
            next.holidayWindow = { start, end, days };
            // Dates outside the range keep the previous general window.
            next.defaultWindowDays = current.defaultWindowDays;
            recognized = true;
          }
        }
      } else if (lower.includes("holiday") || lower.includes("delivered")) {
        // A date-scoped change without a readable range should not widen all dates.
        next.defaultWindowDays = current.defaultWindowDays;
      }
    }
  }

  if (recognized) {
    next.name = lower.includes("holiday") ? "holiday" : `${current.name}-change`;
  }

  validatePolicyConfig(next);
  return next;
}

/** Persistent version registry for production products. */
export class LiveProductStore {
  private readonly storageDir: string;
  private readonly storePath: string;
  private readonly now: () => Date;
  private readonly products = new Map<string, ProductRecord>();

  constructor(options: LiveProductStoreOptions) {
    this.storageDir = options.storageDir;
    this.storePath = path.join(this.storageDir, STORE_FILE_NAME);
    this.now = options.now ?? (() => new Date());
    this.load();
  }

  registerVersion(productId: string, version: string, policy: PolicyConfig): VersionConfig {
    if (productId.trim().length === 0 || version.trim().length === 0) {
      throw new Error("Product id and version are required.");
    }
    validatePolicyConfig(policy);

    let product = this.products.get(productId);
    if (!product) {
      product = { product_id: productId, versions: {} };
      this.products.set(productId, product);
    }

    const existing = product.versions[version];
    if (existing) {
      return structuredClone(existing);
    }

    const config: VersionConfig = {
      version,
      policy: structuredClone(policy),
      created_at: this.now().toISOString(),
    };
    product.versions[version] = config;
    this.persist();
    return structuredClone(config);
  }

  activateVersion(productId: string, version: string): void {
    const product = this.products.get(productId);
    if (!product || !product.versions[version]) {
      throw new Error(`Version ${version} is not registered for product ${productId}.`);
    }

    product.live_version = version;
    this.persist();
  }

  getProduct(productId: string): ProductRecord | undefined {
    const product = this.products.get(productId);
    return product ? structuredClone(product) : undefined;
  }

  getLiveVersion(productId: string): string | undefined {
    return this.products.get(productId)?.live_version;
  }

  getVersionConfig(productId: string, version: string): VersionConfig | undefined {
    const versionConfig = this.products.get(productId)?.versions[version];
    return versionConfig ? structuredClone(versionConfig) : undefined;
  }

  getLiveVersionConfig(productId: string): VersionConfig | undefined {
    const product = this.products.get(productId);
    if (!product?.live_version) {
      return undefined;
    }
    return this.getVersionConfig(productId, product.live_version);
  }

  hasVersion(productId: string, version: string): boolean {
    return Boolean(this.products.get(productId)?.versions[version]);
  }

  nextVersion(productId: string): string {
    const count = Object.keys(this.products.get(productId)?.versions ?? {}).length;
    return `${count + 1}.0.0`;
  }

  private load(): void {
    if (!fs.existsSync(this.storePath)) {
      return;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<ProductStoreFile>;

    if (
      !parsed ||
      parsed.version !== STORE_VERSION ||
      typeof parsed.products !== "object" ||
      parsed.products === null ||
      Array.isArray(parsed.products)
    ) {
      throw new Error("Product store file is not valid.");
    }

    for (const [productId, record] of Object.entries(parsed.products)) {
      if (
        !isValidProductRecord(record) ||
        record.product_id !== productId ||
        (record.live_version !== undefined &&
          !Object.hasOwn(record.versions, record.live_version)) ||
        this.products.has(productId)
      ) {
        throw new Error("Invalid or duplicate persisted record");
      }

      this.products.set(productId, record);
    }
  }

  private persist(): void {
    fs.mkdirSync(this.storageDir, { recursive: true });

    const products: Record<string, ProductRecord> = {};
    for (const [productId, product] of this.products) {
      products[productId] = product;
    }

    const store: ProductStoreFile = {
      version: STORE_VERSION,
      products,
    };
    const text = JSON.stringify(store, null, 2);
    const tempPath = `${this.storePath}.${process.pid}.tmp`;

    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, this.storePath);
  }
}

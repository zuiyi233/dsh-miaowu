export const DELIVERY_SCHEMA_VERSION = 1;

export const DELIVERY_ROUTES = {
  export: "/oh-story/delivery/export",
  check: "/oh-story/delivery/format-check"
} as const;

export const DELIVERY_FORMATS = ["epub", "docx", "txt"] as const;
export type DeliveryFormat = (typeof DELIVERY_FORMATS)[number];

export const DELIVERY_PLATFORMS = ["qidian", "fanqie", "qimao", "jjwxc", "zhihu"] as const;
export type DeliveryPlatform = (typeof DELIVERY_PLATFORMS)[number];

export const PLATFORM_LABELS: Readonly<Record<DeliveryPlatform, string>> = {
  qidian: "起点",
  fanqie: "番茄",
  qimao: "七猫",
  jjwxc: "晋江",
  zhihu: "知乎盐选"
};

export type DeliveryCheckStatus = "pass" | "warn" | "fail";

export interface DeliveryCheckItem {
  readonly code: string;
  readonly status: DeliveryCheckStatus;
  readonly message: string;
  readonly chapter?: string | undefined;
  readonly line?: number | undefined;
}

export interface DeliveryFormatCheck {
  readonly schemaVersion: number;
  readonly platform: DeliveryPlatform;
  readonly platformLabel: string;
  readonly book: string;
  readonly status: DeliveryCheckStatus;
  readonly chapters: number;
  readonly totalChars: number;
  readonly items: readonly DeliveryCheckItem[];
}

export interface DeliveryExportResult {
  readonly schemaVersion: number;
  readonly book: string;
  readonly format: DeliveryFormat;
  readonly path: string;
  readonly bytes: number;
  readonly chapters: number;
  readonly check: DeliveryFormatCheck | null;
}

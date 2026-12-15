import "server-only";
import { createHash } from "node:crypto";
import exifr from "exifr";

export type EvidenceMetadata = {
  capturedAt: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  /** Whether the photo carried GPS data. Coordinates are deliberately not stored. */
  hasLocation: boolean;
};

export type EvidenceFlag = { flagType: string; details: Record<string, string> };

// EXIF times have no time zone, so allow for the largest UTC offset when comparing.
const TIME_ZONE_SLACK_MS = 14 * 60 * 60 * 1000;

export function sha256(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

export async function readMetadata(body: Buffer): Promise<EvidenceMetadata> {
  let tags: Record<string, unknown> | undefined;
  try {
    tags = await exifr.parse(body, { tiff: true, exif: true, gps: true });
  } catch {
    tags = undefined;
  }
  const captured = tags?.DateTimeOriginal ?? tags?.CreateDate;
  return {
    capturedAt: captured instanceof Date && !Number.isNaN(captured.getTime()) ? captured.toISOString() : null,
    cameraMake: typeof tags?.Make === "string" ? tags.Make : null,
    cameraModel: typeof tags?.Model === "string" ? tags.Model : null,
    hasLocation: typeof tags?.latitude === "number" && typeof tags?.longitude === "number",
  };
}

/** Heuristic warnings for an admin; none of them block a proposal. */
export function evidenceFlags(metadata: EvidenceMetadata, context: {
  marketCreatedAt: Date;
  now: Date;
  duplicateOf: string | null;
}): EvidenceFlag[] {
  const flags: EvidenceFlag[] = [];
  if (context.duplicateOf) flags.push({ flagType: "duplicate_photo", details: { evidenceFileId: context.duplicateOf } });
  if (!metadata.capturedAt) {
    flags.push({ flagType: "missing_capture_time", details: {} });
    return flags;
  }
  const captured = new Date(metadata.capturedAt).getTime();
  if (captured < context.marketCreatedAt.getTime() - TIME_ZONE_SLACK_MS) {
    flags.push({ flagType: "captured_before_market", details: { capturedAt: metadata.capturedAt } });
  }
  if (captured > context.now.getTime() + TIME_ZONE_SLACK_MS) {
    flags.push({ flagType: "captured_in_future", details: { capturedAt: metadata.capturedAt } });
  }
  return flags;
}

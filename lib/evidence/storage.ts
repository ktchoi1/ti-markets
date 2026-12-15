import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const MAX_EVIDENCE_BYTES = 15 * 1024 * 1024;

export const EVIDENCE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

const contentTypeByExtension = Object.fromEntries(Object.entries(EVIDENCE_TYPES).map(([type, ext]) => [ext, type]));
const PATH_PATTERN = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|heic|heif)$/;
const UPLOAD_URL_SECONDS = 10 * 60;

/**
 * Where the browser sends the photo. Uploads go straight to storage so phone
 * photos are not limited by the app server's request-size limit.
 */
export type UploadTarget =
  | { kind: "supabase"; supabaseUrl: string; anonKey: string; bucket: string; path: string; token: string }
  | { kind: "local"; url: string; path: string };

function bucket(): string {
  return process.env.EVIDENCE_BUCKET || "evidence";
}

function supabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Local-disk storage is a development fallback when Supabase Storage is not configured. */
export function usesLocalStorage(): boolean {
  if (supabaseAdmin()) return false;
  if (process.env.NODE_ENV === "production") {
    throw new Error("Evidence storage requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  }
  return true;
}

function localDirectory(): string {
  return path.resolve(process.env.EVIDENCE_LOCAL_DIR || ".evidence-uploads");
}

function localSigningKey(): string {
  const secret = process.env.MOCK_AUTH_SECRET || process.env.DEMO_AUTH_SECRET || process.env.DATABASE_URL;
  if (!secret) throw new Error("Local evidence uploads need MOCK_AUTH_SECRET.");
  return secret;
}

function localSignature(objectPath: string, expires: number): string {
  return createHmac("sha256", localSigningKey()).update(`evidence-upload:${objectPath}:${expires}`).digest("hex");
}

export function isEvidencePath(objectPath: string): boolean {
  return PATH_PATTERN.test(objectPath);
}

export function contentTypeForPath(objectPath: string): string {
  return contentTypeByExtension[objectPath.split(".").pop() ?? ""] ?? "application/octet-stream";
}

export async function createUploadTarget(objectPath: string): Promise<UploadTarget> {
  if (!isEvidencePath(objectPath)) throw new Error("Invalid evidence path.");
  if (usesLocalStorage()) {
    const expires = Math.floor(Date.now() / 1000) + UPLOAD_URL_SECONDS;
    const query = new URLSearchParams({ path: objectPath, expires: String(expires), sig: localSignature(objectPath, expires) });
    return { kind: "local", url: `/api/evidence/upload?${query}`, path: objectPath };
  }
  const { data, error } = await supabaseAdmin()!.storage.from(bucket()).createSignedUploadUrl(objectPath);
  if (error || !data) throw new Error(`Could not prepare the upload: ${error?.message ?? "unknown error"}`);
  return {
    kind: "supabase",
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL!,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
    bucket: bucket(),
    path: objectPath,
    token: data.token,
  };
}

/** Validates a signed local upload URL and writes the file. Development only. */
export async function writeLocalUpload(objectPath: string, expires: number, signature: string, body: Buffer): Promise<void> {
  if (!usesLocalStorage()) throw new Error("Local evidence storage is disabled.");
  if (!isEvidencePath(objectPath)) throw new Error("Invalid evidence path.");
  if (!Number.isFinite(expires) || expires < Date.now() / 1000) throw new Error("This upload link has expired.");
  const expected = Buffer.from(localSignature(objectPath, expires));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) throw new Error("Invalid upload signature.");
  if (body.length === 0 || body.length > MAX_EVIDENCE_BYTES) throw new Error("Photos must be under 15 MB.");
  await writeLocalObject(objectPath, body);
}

export async function writeLocalObject(objectPath: string, body: Buffer): Promise<void> {
  const target = path.join(localDirectory(), objectPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, body, { flag: "wx" });
}

/** Reads an uploaded object, or returns null if nothing was uploaded at that path. */
export async function readEvidenceObject(objectPath: string): Promise<Buffer | null> {
  if (!isEvidencePath(objectPath)) return null;
  if (usesLocalStorage()) {
    try {
      return await readFile(path.join(localDirectory(), objectPath));
    } catch {
      return null;
    }
  }
  const { data, error } = await supabaseAdmin()!.storage.from(bucket()).download(objectPath);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

/** A short-lived link for viewing a Supabase-stored photo; null when stored locally. */
export async function signedViewUrl(objectPath: string): Promise<string | null> {
  if (usesLocalStorage()) return null;
  const { data, error } = await supabaseAdmin()!.storage.from(bucket()).createSignedUrl(objectPath, 60);
  if (error || !data) throw new Error(`Could not open the photo: ${error?.message ?? "unknown error"}`);
  return data.signedUrl;
}

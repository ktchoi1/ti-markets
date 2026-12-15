import { NextResponse } from "next/server";
import { MAX_EVIDENCE_BYTES, writeLocalUpload } from "@/lib/evidence/storage";

export const dynamic = "force-dynamic";

/** Receives a photo PUT to a signed local upload URL. Used only when Supabase Storage is not configured. */
export async function PUT(request: Request) {
  const url = new URL(request.url);
  const declaredSize = Number(request.headers.get("content-length") ?? 0);
  if (declaredSize > MAX_EVIDENCE_BYTES) {
    return NextResponse.json({ error: "Photos must be under 15 MB." }, { status: 413 });
  }
  try {
    await writeLocalUpload(
      url.searchParams.get("path") ?? "",
      Number(url.searchParams.get("expires")),
      url.searchParams.get("sig") ?? "",
      Buffer.from(await request.arrayBuffer()),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
  return new NextResponse(null, { status: 204 });
}

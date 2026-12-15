import { NextResponse } from "next/server";
import { hasCurrentConsent } from "@/lib/auth/guards";
import { getSessionUser } from "@/lib/auth/session";
import { database } from "@/lib/db/client";
import { contentTypeForPath, readEvidenceObject, signedViewUrl } from "@/lib/evidence/storage";

export const dynamic = "force-dynamic";

/** Shows an evidence photo to signed-in, consented members. */
export async function GET(_request: Request, { params }: { params: Promise<{ evidenceId: string }> }) {
  const user = await getSessionUser();
  if (!user || user.status !== "active" || !(await hasCurrentConsent(user.id))) {
    return NextResponse.json({ error: "Sign in to view evidence." }, { status: 401 });
  }
  const { evidenceId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(evidenceId)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const [file] = await database()<{ storagePath: string }[]>`
    select storage_path as "storagePath" from evidence_files where id = ${evidenceId}
  `;
  if (!file) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const signed = await signedViewUrl(file.storagePath);
  if (signed) return NextResponse.redirect(signed);
  const body = await readEvidenceObject(file.storagePath);
  if (!body) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "content-type": contentTypeForPath(file.storagePath),
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}

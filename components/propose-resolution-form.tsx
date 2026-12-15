"use client";

import { createClient } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { proposeResolutionAction, startEvidenceUploadAction } from "@/app/actions/proposals";
import type { UploadTarget } from "@/lib/evidence/storage";

const typeByExtension: Record<string, string> = { heic: "image/heic", heif: "image/heif" };

// Some browsers leave File.type empty for HEIC photos.
function photoType(file: File): string {
  return file.type || typeByExtension[file.name.split(".").pop()?.toLocaleLowerCase() ?? ""] || "";
}

async function upload(target: UploadTarget, file: File, contentType: string): Promise<string | null> {
  if (target.kind === "local") {
    const response = await fetch(target.url, { method: "PUT", body: file, headers: { "content-type": contentType } });
    if (response.ok) return null;
    const body = await response.json().catch(() => null) as { error?: string } | null;
    return body?.error ?? "The photo upload failed.";
  }
  const { error } = await createClient(target.supabaseUrl, target.anonKey).storage
    .from(target.bucket)
    .uploadToSignedUrl(target.path, target.token, file, { contentType });
  return error ? `The photo upload failed: ${error.message}` : null;
}

export function ProposeResolutionForm({ marketId, outcomes, disputeWindow }: {
  marketId: string;
  outcomes: { id: string; label: string }[];
  /** e.g. "24 hours" */
  disputeWindow: string;
}) {
  const router = useRouter();
  const [outcomeId, setOutcomeId] = useState("");
  const [statement, setStatement] = useState("");
  const [photo, setPhoto] = useState<{ file: File; captureMethod: "camera" | "file_upload" } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      let evidencePath: string | null = null;
      if (photo) {
        const contentType = photoType(photo.file);
        const started = await startEvidenceUploadAction({ marketId, contentType, byteSize: photo.file.size });
        if (!started.ok) return setError(started.message);
        const uploadError = await upload(started.value, photo.file, contentType);
        if (uploadError) return setError(uploadError);
        evidencePath = started.value.path;
      }
      const result = await proposeResolutionAction({
        marketId, outcomeId, statement, evidencePath, captureMethod: photo?.captureMethod ?? "file_upload",
      });
      if (!result.ok) return setError(result.message);
      router.refresh();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  const pickPhoto = (captureMethod: "camera" | "file_upload") => (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (preview) URL.revokeObjectURL(preview);
    setPhoto(file ? { file, captureMethod } : null);
    // Browsers other than Safari cannot preview HEIC, so those show a file tile instead.
    setPreview(file && !/hei[cf]/i.test(photoType(file)) ? URL.createObjectURL(file) : null);
    event.target.value = "";
  };

  const removePhoto = () => {
    if (preview) URL.revokeObjectURL(preview);
    setPhoto(null);
    setPreview(null);
  };

  const ready = outcomeId !== "" && statement.trim().length >= 5;

  return (
    <form className="proposal-form" onSubmit={submit}>
      <p className="quiet">Trading has closed. Propose how this market resolved; other traders then have {disputeWindow} to dispute it.</p>

      <div className="proposal-step">
        <span className="proposal-step-label" id="proposal-outcome-label">1. What happened?</span>
        <div className="proposal-outcomes" role="radiogroup" aria-labelledby="proposal-outcome-label">
          {outcomes.map((outcome) => (
            <button key={outcome.id} type="button" role="radio" aria-checked={outcomeId === outcome.id}
              onClick={() => setOutcomeId(outcome.id)}>
              {outcome.label}
            </button>
          ))}
        </div>
      </div>

      <label className="proposal-step">
        <span className="proposal-step-label">2. Explain your call</span>
        <textarea className="proposal-textarea" value={statement} onChange={(event) => setStatement(event.target.value)}
          rows={3} minLength={5} maxLength={2000} required
          placeholder="e.g. It rained from noon to 3pm; photo of the courtyard attached." />
        <small className="proposal-count">{statement.length}/2000</small>
      </label>

      <div className="proposal-step">
        <span className="proposal-step-label">3. Add a photo <em>(optional, under 15 MB)</em></span>
        {photo ? (
          <div className="proposal-photo-chosen">
            {preview
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={preview} alt="Selected evidence" />
              : <span className="proposal-photo-tile" aria-hidden>Photo</span>}
            <div>
              <strong>{photo.file.name}</strong>
              <small>{(photo.file.size / 1_048_576).toFixed(1)} MB · {photo.captureMethod === "camera" ? "taken now" : "uploaded"}</small>
              <button type="button" onClick={removePhoto}>Remove</button>
            </div>
          </div>
        ) : (
          <div className="proposal-photo-pick">
            <label className="proposal-photo-button">
              <CameraIcon />
              Upload photo
              <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" onChange={pickPhoto("file_upload")} />
            </label>
            <label className="proposal-photo-link">
              or take a photo now
              <input type="file" accept="image/*" capture="environment" onChange={pickPhoto("camera")} />
            </label>
          </div>
        )}
      </div>

      {error ? <p className="trade-alert" role="alert">{error}</p> : null}
      <button className="proposal-submit" type="submit" disabled={pending || !ready}>
        {pending ? "Submitting…" : "Propose resolution"}
      </button>
    </form>
  );
}

function CameraIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13.5" r="3.5" />
    </svg>
  );
}

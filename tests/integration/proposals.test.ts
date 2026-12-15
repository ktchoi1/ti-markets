import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeLocalObject, writeLocalUpload } from "@/lib/evidence/storage";
import {
  disputeProposal, finalizeUndisputed, getProposal, proposeResolution, startEvidenceUpload,
} from "@/lib/resolution/proposals";
import { closeTradingNow, executePayout, resolveMarket } from "@/lib/resolution/service";
import { executeTrade } from "@/lib/trading/service";
import { createTestMarket, createUser, resetDatabase, sql, testDatabaseUrl, type TestUser } from "./helpers";

const integration = describe.skipIf(!testDatabaseUrl);

/** A minimal JPEG whose EXIF DateTimeOriginal is `capturedAt` ("YYYY:MM:DD HH:MM:SS"). */
function jpegWithCaptureTime(capturedAt: string, salt: string = randomUUID()): Buffer {
  const tiff = Buffer.alloc(64);
  tiff.write("II", 0, "ascii");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8); // IFD0: one entry pointing at the EXIF IFD
  tiff.writeUInt16LE(0x8769, 10);
  tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt32LE(26, 18);
  tiff.writeUInt32LE(0, 22);
  tiff.writeUInt16LE(1, 26); // EXIF IFD: DateTimeOriginal
  tiff.writeUInt16LE(0x9003, 28);
  tiff.writeUInt16LE(2, 30);
  tiff.writeUInt32LE(20, 32);
  tiff.writeUInt32LE(44, 36);
  tiff.writeUInt32LE(0, 40);
  tiff.write(`${capturedAt}\0`, 44, "ascii");
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  // A comment segment makes each generated photo unique unless the same salt is reused.
  const comment = Buffer.from(salt);
  const commentLength = Buffer.alloc(2);
  commentLength.writeUInt16BE(comment.length + 2);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1]), length, payload,
    Buffer.from([0xff, 0xfe]), commentLength, comment,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function exifNow(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ").replaceAll("-", ":");
}

async function uploadPhoto(user: TestUser, marketId: string, body: Buffer, contentType = "image/jpeg"): Promise<string> {
  const target = await startEvidenceUpload(user.id, { marketId, contentType, byteSize: body.length });
  expect(target.kind).toBe("local");
  await writeLocalObject(target.path, body);
  return target.path;
}

async function flagsFor(marketId: string): Promise<string[]> {
  return (await getProposal(marketId))?.evidence?.flags ?? [];
}

integration("resolution proposals, evidence and disputes", () => {
  let admin: TestUser;
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;
  let outsider: TestUser;
  let evidenceDir: string;

  async function closedMarketWithTrades() {
    const market = await createTestMarket(admin.id);
    const [yes, no] = market.outcomeIds;
    for (const [user, outcomeId] of [[alice, yes], [bob, no], [carol, yes]] as const) {
      const result = await executeTrade(user.id, { marketId: market.id, outcomeId, kind: "buy_shares", amount: 10, idempotencyKey: randomUUID() });
      expect(result.accepted).toBe(true);
    }
    await closeTradingNow(admin.id, market.id);
    return market;
  }

  beforeAll(async () => {
    evidenceDir = mkdtempSync(path.join(tmpdir(), "tiger-evidence-"));
    process.env.EVIDENCE_LOCAL_DIR = evidenceDir;
    process.env.MOCK_AUTH_SECRET = "test-secret-test-secret-test-secret-00";
    await resetDatabase();
    admin = await createUser("Admin", true);
    alice = await createUser("Alice");
    bob = await createUser("Bob");
    carol = await createUser("Carol");
    outsider = await createUser("Outsider");
  }, 30_000);

  afterAll(async () => {
    delete process.env.DISPUTE_WINDOW_MINUTES;
    rmSync(evidenceDir, { recursive: true, force: true });
    await sql?.end();
  });

  it("lets a trader propose with a photo, another dispute it, and an admin decide and pay out", async () => {
    const open = await createTestMarket(admin.id);
    await executeTrade(alice.id, { marketId: open.id, outcomeId: open.outcomeIds[0], kind: "buy_shares", amount: 5, idempotencyKey: randomUUID() });
    await expect(startEvidenceUpload(alice.id, { marketId: open.id, contentType: "image/jpeg", byteSize: 100 }))
      .rejects.toThrow("once trading has closed");

    const market = await closedMarketWithTrades();
    const [yes, no] = market.outcomeIds;
    await expect(startEvidenceUpload(outsider.id, { marketId: market.id, contentType: "image/jpeg", byteSize: 100 }))
      .rejects.toThrow("Only traders");
    await expect(startEvidenceUpload(alice.id, { marketId: market.id, contentType: "application/pdf", byteSize: 100 }))
      .rejects.toThrow("JPEG, PNG, WebP or HEIC");

    const photoPath = await uploadPhoto(alice, market.id, jpegWithCaptureTime(exifNow()));
    await proposeResolution(alice.id, {
      marketId: market.id, outcomeId: yes, statement: "Rain gauge photo from Saturday.", evidencePath: photoPath, captureMethod: "camera",
    });

    const proposal = await getProposal(market.id);
    expect(proposal).toMatchObject({ outcomeId: yes, proposedBy: alice.id, windowOpen: true, requiresAdminReview: false });
    expect(proposal?.evidence?.flags).toEqual([]);
    expect(proposal?.evidence?.captureMethod).toBe("camera");
    expect(proposal?.evidence?.metadata.capturedAt).not.toBeNull();
    const windowHours = (proposal!.disputeClosesAt.getTime() - proposal!.proposedAt.getTime()) / 3_600_000;
    expect(windowHours).toBeCloseTo(24, 3);

    await expect(proposeResolution(bob.id, {
      marketId: market.id, outcomeId: no, statement: "It did not rain.", evidencePath: null, captureMethod: "file_upload",
    })).rejects.toThrow("already been proposed");
    await expect(resolveMarket(admin.id, { marketId: market.id, outcomeId: yes, rationale: "Skipping the window." }))
      .rejects.toThrow("open for disputes until");

    await expect(disputeProposal(alice.id, { proposalId: proposal!.id, reason: "Disputing myself" })).rejects.toThrow("your own proposal");
    await expect(disputeProposal(outsider.id, { proposalId: proposal!.id, reason: "I never traded" })).rejects.toThrow("Only traders");
    await disputeProposal(bob.id, { proposalId: proposal!.id, reason: "That photo is from a sprinkler." });
    await expect(disputeProposal(bob.id, { proposalId: proposal!.id, reason: "Disputing twice" })).rejects.toThrow("already disputed");
    await disputeProposal(carol.id, { proposalId: proposal!.id, reason: "Agree with Bob." });

    const [{ status }] = await sql!<{ status: string }[]>`select status from markets where id = ${market.id}`;
    expect(status).toBe("disputed");
    expect((await getProposal(market.id))?.disputes.map((dispute) => dispute.submittedBy)).toEqual([bob.id, carol.id]);

    // A disputed market can be decided by an admin immediately.
    await expect(finalizeUndisputed(admin.id, market.id)).rejects.toThrow();
    await resolveMarket(admin.id, { marketId: market.id, outcomeId: no, rationale: "Reviewed the disputes; sprinkler photo." });
    const bobBefore = Number((await sql!<{ b: string }[]>`select available_balance as b from wallets where user_id = ${bob.id}`)[0].b);
    await executePayout(admin.id, market.id);
    const bobAfter = Number((await sql!<{ b: string }[]>`select available_balance as b from wallets where user_id = ${bob.id}`)[0].b);
    expect(bobAfter).toBeCloseTo(bobBefore + 10, 6);

    const events = await sql!<{ eventType: string }[]>`
      select event_type as "eventType" from research_events
      where market_id = ${market.id} and event_type like 'resolution.%'
      order by sequence_id
    `;
    expect(events.map((event) => event.eventType)).toEqual(["resolution.proposed", "resolution.disputed", "resolution.disputed"]);
  });

  it("finalizes an undisputed proposal in one click only after the window closes", async () => {
    process.env.DISPUTE_WINDOW_MINUTES = "0.02"; // about one second
    try {
      const market = await closedMarketWithTrades();
      const [yes] = market.outcomeIds;
      await proposeResolution(carol.id, {
        marketId: market.id, outcomeId: yes, statement: "Saw it raining at noon.", evidencePath: null, captureMethod: "file_upload",
      });
      expect((await getProposal(market.id))?.requiresAdminReview).toBe(true);
      await expect(finalizeUndisputed(admin.id, market.id)).rejects.toThrow("still open");

      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const proposal = await getProposal(market.id);
      expect(proposal?.windowOpen).toBe(false);
      await expect(disputeProposal(bob.id, { proposalId: proposal!.id, reason: "Too late to object" })).rejects.toThrow("closed");
      await expect(finalizeUndisputed(alice.id, market.id)).rejects.toThrow("Administrator access required");

      await finalizeUndisputed(admin.id, market.id);
      const [decision] = await sql!<{ finalOutcomeId: string; rationale: string }[]>`
        select final_outcome_id as "finalOutcomeId", rationale from resolution_decisions where market_id = ${market.id}
      `;
      expect(decision.finalOutcomeId).toBe(yes);
      expect(decision.rationale).toBe("Undisputed proposal by Carol: Saw it raining at noon.");
      await expect(finalizeUndisputed(admin.id, market.id)).rejects.toThrow();
      const payout = await executePayout(admin.id, market.id);
      expect(payout.recipients).toBe(2);
    } finally {
      delete process.env.DISPUTE_WINDOW_MINUTES;
    }
  });

  it("flags reused, undated and old photos for admin review", async () => {
    const reused = jpegWithCaptureTime(exifNow(), "same-photo");
    const first = await closedMarketWithTrades();
    await proposeResolution(alice.id, {
      marketId: first.id, outcomeId: first.outcomeIds[0], statement: "Original photo.",
      evidencePath: await uploadPhoto(alice, first.id, reused), captureMethod: "camera",
    });
    expect(await flagsFor(first.id)).toEqual([]);

    const second = await closedMarketWithTrades();
    await proposeResolution(bob.id, {
      marketId: second.id, outcomeId: second.outcomeIds[0], statement: "Same photo again.",
      evidencePath: await uploadPhoto(bob, second.id, reused), captureMethod: "file_upload",
    });
    expect(await flagsFor(second.id)).toEqual(["duplicate_photo"]);
    expect((await getProposal(second.id))?.requiresAdminReview).toBe(true);

    const third = await closedMarketWithTrades();
    const pngWithoutExif = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(randomUUID())]);
    await proposeResolution(carol.id, {
      marketId: third.id, outcomeId: third.outcomeIds[1], statement: "Screenshot of the forecast.",
      evidencePath: await uploadPhoto(carol, third.id, pngWithoutExif, "image/png"), captureMethod: "file_upload",
    });
    expect(await flagsFor(third.id)).toEqual(["missing_capture_time"]);

    const fourth = await closedMarketWithTrades();
    await proposeResolution(alice.id, {
      marketId: fourth.id, outcomeId: fourth.outcomeIds[0], statement: "Old rain photo.",
      evidencePath: await uploadPhoto(alice, fourth.id, jpegWithCaptureTime("2020:04:01 12:00:00")), captureMethod: "camera",
    });
    expect(await flagsFor(fourth.id)).toEqual(["captured_before_market"]);
  });

  it("rejects photos from another market, missing uploads and forged upload links", async () => {
    const market = await closedMarketWithTrades();
    const other = await closedMarketWithTrades();
    const otherPath = await uploadPhoto(alice, other.id, jpegWithCaptureTime(exifNow()));
    await expect(proposeResolution(alice.id, {
      marketId: market.id, outcomeId: market.outcomeIds[0], statement: "Borrowed photo.", evidencePath: otherPath, captureMethod: "camera",
    })).rejects.toThrow("does not belong to this market");

    const target = await startEvidenceUpload(alice.id, { marketId: market.id, contentType: "image/jpeg", byteSize: 500 });
    await expect(proposeResolution(alice.id, {
      marketId: market.id, outcomeId: market.outcomeIds[0], statement: "Never uploaded.", evidencePath: target.path, captureMethod: "camera",
    })).rejects.toThrow("did not finish");

    if (target.kind !== "local") throw new Error("expected local storage in tests");
    const params = new URL(target.url, "http://localhost").searchParams;
    const expires = Number(params.get("expires"));
    await expect(writeLocalUpload(target.path, expires, "0".repeat(64), Buffer.from("x"))).rejects.toThrow("Invalid upload signature");
    await expect(writeLocalUpload(target.path, Math.floor(Date.now() / 1000) - 1, params.get("sig")!, Buffer.from("x")))
      .rejects.toThrow("expired");
    await writeLocalUpload(target.path, expires, params.get("sig")!, jpegWithCaptureTime(exifNow()));
    await proposeResolution(alice.id, {
      marketId: market.id, outcomeId: market.outcomeIds[0], statement: "Uploaded through the signed link.", evidencePath: target.path, captureMethod: "camera",
    });
    expect(await flagsFor(market.id)).toEqual([]);
  });
});

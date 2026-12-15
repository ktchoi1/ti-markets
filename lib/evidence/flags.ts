/** Member-facing text for evidence flags. Kept apart from inspect.ts so pages don't load the EXIF parser. */
export const flagDescriptions: Record<string, string> = {
  duplicate_photo: "This exact photo was already submitted as evidence.",
  missing_capture_time: "The photo has no capture time (it may be a screenshot or edited).",
  captured_before_market: "The photo was taken before this market was created.",
  captured_in_future: "The photo's capture time is in the future.",
  no_evidence: "No photo was attached.",
};

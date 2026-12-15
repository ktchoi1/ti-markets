import { redirect } from "next/navigation";
import { acceptConsent } from "@/app/actions/auth";
import { hasCurrentConsent, requireUser } from "@/lib/auth/guards";
import { database } from "@/lib/db/client";

export const dynamic = "force-dynamic";

export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser();
  if (await hasCurrentConsent(user.id)) redirect("/markets");
  const { error } = await searchParams;
  const sql = database();
  const [document] = await sql<{ title: string; bodyMarkdown: string }[]>`
    select title, body_markdown as "bodyMarkdown" from consent_documents
    where retired_at is null order by active_from desc limit 1
  `;
  return (
    <main className="container" style={{ minHeight: "100vh", display: "grid", placeItems: "center", paddingBlock: 24 }}>
      <section className="card" style={{ width: "min(100%, 640px)", padding: "clamp(24px, 6vw, 46px)" }}>
        <p className="eyebrow">Before you trade</p>
        <h1 style={{ fontSize: "clamp(2rem, 7vw, 3.2rem)", letterSpacing: "-.045em", margin: "12px 0" }}>{document?.title ?? "Research participation"}</h1>
        <p style={{ lineHeight: 1.7, whiteSpace: "pre-line" }}>{document?.bodyMarkdown}</p>
        <ul className="muted" style={{ lineHeight: 1.7, paddingLeft: 22 }}>
          <li>Trading, market, and resolution actions are recorded.</li>
          <li>Authorized project administrators can access identifiable records.</li>
          <li>Research exports use a stable pseudonymous identifier.</li>
          <li>Please keep trades and markets somewhat appropriate.</li>
        </ul>
        {error === "consent-failed" ? (
          <p className="login-alert" role="alert">Could not save consent. Please try again.</p>
        ) : null}
        <form action={acceptConsent}><button className="btn btn-primary" type="submit" style={{ width: "100%", marginTop: 12 }}>I understand and consent</button></form>
      </section>
    </main>
  );
}

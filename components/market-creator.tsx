"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";

export function MarketCreator({ action, defaultClose, error }: {
  action: (formData: FormData) => void | Promise<void>;
  defaultClose: string;
  error?: string;
}) {
  const [question, setQuestion] = useState("");
  const [outcomes, setOutcomes] = useState("YES\nNO");
  const [closes, setCloses] = useState(defaultClose);
  const labels = outcomes.split("\n").map((item) => item.trim()).filter(Boolean);
  const share = labels.length ? 100 / labels.length : 0;
  const closeLabel = formatClose(closes);

  return (
    <form action={action} className="creator">
      <div className="creator-form">
        <h1>What will happen?</h1>
        <label>
          <span>Question</span>
          <input name="question" required minLength={5} maxLength={280} placeholder="Will…?" value={question} onChange={(event) => setQuestion(event.target.value)} />
        </label>
        <label>
          <span>Description <em>(optional)</em></span>
          <textarea name="description" rows={2} placeholder="Context, inside jokes, fine print" />
        </label>
        <div className="creator-split">
          <label>
            <span>Outcomes <em>(one per line)</em></span>
            <textarea className="mono" name="outcomes" required value={outcomes} onChange={(event) => setOutcomes(event.target.value)} />
          </label>
          <label>
            <span>How will this resolve?</span>
            <textarea name="resolutionCriteria" required minLength={5} placeholder="State a specific, observable criterion." />
          </label>
        </div>
        <div className="creator-split">
          <label>
            <span>Trading closes <em>(Eastern time)</em></span>
            <input className="mono" name="tradingClosesAt" type="datetime-local" required value={closes} onChange={(event) => setCloses(event.target.value)} />
          </label>
          <label>
            <span>Liquidity (b)</span>
            <input className="mono" name="liquidityParameter" type="number" min="5" max="10000" step="1" defaultValue="100" required />
          </label>
        </div>
        <div className="creator-window">
          <span>Optional event window <em>(Eastern time)</em></span>
          <div>
            <WindowField name="eventStartsAt" label="Starts" />
            <span aria-hidden>→</span>
            <WindowField name="eventEndsAt" label="Ends" />
          </div>
        </div>
      </div>
      <aside className="creator-side">
        <p>Your market</p>
        <section>
          <div className="preview-meta"><span>by you · just now</span><span>{closeLabel}</span></div>
          <h2>{question.trim() || "Will…?"}</h2>
          <div className="preview-outcomes">
            {(labels.length ? labels : ["YES", "NO"]).map((label) => (
              <div key={label}>
                <span>{label}</span>
                <i><b style={{ width: `${share}%` }} /></i>
                <strong>{Math.round(share)}%</strong>
              </div>
            ))}
          </div>
          <p>Starts at even odds · TI$ 0 volume</p>
        </section>
        {error ? <p className="trade-alert" role="alert">{error}</p> : null}
        <PublishButton />
      </aside>
    </form>
  );
}

function PublishButton() {
  const { pending } = useFormStatus();
  return <button type="submit" disabled={pending}>{pending ? "Publishing…" : "Review & publish"}</button>;
}

function WindowField({ name, label }: { name: string; label: string }) {
  const [active, setActive] = useState(false);
  return (
    <input
      name={name}
      type={active ? "datetime-local" : "text"}
      placeholder={label}
      aria-label={`Event ${label.toLowerCase()}`}
      onFocus={() => setActive(true)}
    />
  );
}

function formatClose(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Closes —";
  return `Closes ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date)}`;
}

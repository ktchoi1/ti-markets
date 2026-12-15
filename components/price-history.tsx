const COLORS = ["#174d35", "#f58025", "#4d67a8", "#a9362d", "#77529d", "#258b88"];

export function PriceHistory({ labels, history }: { labels: string[]; history: Array<{ pricesAfter: number[] }> }) {
  const points = [labels.map(() => 1 / labels.length), ...history.map((item) => item.pricesAfter)];
  return (
    <div>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginBottom: 10 }}>{labels.map((label, index) => <span key={label} style={{ fontSize: ".8rem", fontWeight: 700 }}><i style={{ display: "inline-block", width: 9, height: 9, borderRadius: 9, background: COLORS[index % COLORS.length], marginRight: 5 }} />{label}</span>)}</div>
      <svg viewBox="0 0 600 220" role="img" aria-label="Market probability history" style={{ display: "block", width: "100%", minHeight: 170 }}>
        {[0, .25, .5, .75, 1].map((value) => <g key={value}><line x1="42" x2="592" y1={204 - value * 184} y2={204 - value * 184} stroke="#ddd6c7" /><text x="2" y={208 - value * 184} fontSize="12" fill="#637068">{value * 100}%</text></g>)}
        {labels.map((_, outcomeIndex) => {
          const polyline = points.map((vector, pointIndex) => `${42 + (pointIndex / Math.max(1, points.length - 1)) * 550},${204 - vector[outcomeIndex] * 184}`).join(" ");
          return <polyline key={outcomeIndex} points={polyline} fill="none" stroke={COLORS[outcomeIndex % COLORS.length]} strokeWidth="4" strokeLinejoin="round" strokeLinecap="round" />;
        })}
      </svg>
    </div>
  );
}

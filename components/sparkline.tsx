export function Sparkline({ points }: { points: number[] }) {
  const values = points.length > 1 ? points : [points[0] ?? 0.5, points[0] ?? 0.5];
  const width = 110;
  const height = 24;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const coords = values.map((value, index) => {
    const x = (index / (values.length - 1)) * (width - 2) + 1;
    const y = span === 0 ? height / 2 : height - 2 - ((value - min) / span) * (height - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return (
    <svg className="sparkline" width={110} height={24} viewBox="0 0 110 24" aria-hidden="true">
      <polyline points={coords} fill="none" stroke="#1d5c40" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

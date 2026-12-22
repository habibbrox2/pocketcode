const RAYS = Array.from({ length: 12 }, (_, i) => {
  const a = ((i * 30 - 90 + 10) * Math.PI) / 180;
  const long = i % 2 === 0;
  const r1 = 168;
  const r2 = long ? 232 : 204;
  return {
    x1: 256 + r1 * Math.cos(a),
    y1: 256 + r1 * Math.sin(a),
    x2: 256 + r2 * Math.cos(a),
    y2: 256 + r2 * Math.sin(a),
    stroke: long ? "#FFF3E8" : "#F4B78C",
  };
});

export function AnimatedBurst({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={`anim-burst ${className ?? ""}`} aria-hidden="true" focusable="false">
      <g className="burst-rays">
        {RAYS.map((r, i) => (
          <line key={i} x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} stroke={r.stroke} strokeWidth="26" strokeLinecap="round" />
        ))}
      </g>
      <g className="burst-pocket">
        <rect x="174" y="176" width="164" height="196" rx="36" fill="#FFF3E8" />
        <polygon points="174,182 338,182 256,250" fill="#F4B78C" />
        <polygon points="174,176 338,176 256,240" fill="#96442A" />
        <text x="256" y="316" fontFamily="Arial, Helvetica, sans-serif" fontSize="118" fontWeight="700" fill="#C05F3C" textAnchor="middle" dominantBaseline="central">
          P
        </text>
      </g>
    </svg>
  );
}

/** A database cylinder seen through an inspection lens. Drawn in the accent colour, 1.6 px strokes. */
export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0 text-brand">
      {/* The cylinder: top ellipse, sides, and one band. */}
      <ellipse cx="9.5" cy="5" rx="6.5" ry="2.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M3 5v11c0 1.4 2.9 2.5 6.5 2.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M16 5v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M3 10.5c0 1.4 2.9 2.5 6.5 2.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      {/* The lens, filled with the page colour so it sits in front of the cylinder. */}
      <circle cx="15.5" cy="14.5" r="4.25" fill="var(--color-panel)" stroke="currentColor" strokeWidth="1.6" />
      <path d="M18.6 17.6 21.5 20.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

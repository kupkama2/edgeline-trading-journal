/** The mark, apart from the shell so the shared chart page can wear it too. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-label="Edgeline logo"
      role="img"
      className={className}
    >
      <path fill="currentColor" d="M8 3h24l-5 7H3zM5 13h20l-5 6H0zM5 22h21l-5 7H0z" />
    </svg>
  );
}

/** The three cuts of the mark set the slope of the small masthead lettering. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 101 16" aria-hidden="true" className={className}>
      <g transform="translate(3 1.6) skewX(-9)" fill="none" stroke="currentColor" strokeWidth="2.85">
        <path d="M10 0H1.5v13H10 M1.5 6.35H9" />
        <path d="M14 0h3.8q5 0 5 5.2v2.6q0 5.2-5 5.2H14z" />
        <path d="M36.5 3.65Q36.5 0 32 0q-5 0-5 5v3q0 5 5 5h4.5V7H32" />
        <path d="M50 0h-8.5v13H50 M41.5 6.35H49 M54 -1.4V13h8 M66 -1.4v15.8" strokeLinecap="butt" />
        <path d="M71 14.4V0h.6l8.4 13h.6V-1.4 M95 0h-9v13h9 M86 6.35h8" />
      </g>
    </svg>
  );
}

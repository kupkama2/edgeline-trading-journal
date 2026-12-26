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

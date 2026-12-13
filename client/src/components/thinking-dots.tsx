/** Three dots rising in turn: the chat is working on an answer. */
export function ThinkingDots({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-[3px] ${className}`} role="status" aria-label="Thinking" data-testid="chat-thinking-dots">
      {[0, 160, 320].map((d) => (
        <span key={d} className="h-1.5 w-1.5 animate-chat-dot rounded-full bg-primary motion-reduce:animate-none" style={{ animationDelay: `${d}ms` }} />
      ))}
    </span>
  );
}

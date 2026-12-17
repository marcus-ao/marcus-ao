export default function SkipLink() {
  return (
    <a
      href="#main-content"
      className="fixed top-3 left-3 z-[1300] -translate-y-[calc(100%_+_1.5rem)] rounded-md border border-border bg-popover px-3 py-1.5 text-foreground no-underline shadow-[var(--control-shadow)] transition-transform duration-200 ease-[var(--ease-standard)] focus-visible:translate-y-0"
    >
      Skip to content
    </a>
  );
}

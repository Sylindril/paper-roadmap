import { useRef, type ReactNode } from 'react';

/** A button that opens the native date picker; looks like whatever `children` is. */
export function DatePick({
  value,
  onChange,
  children,
  className,
  title,
}: {
  value: string;
  onChange: (date: string) => void;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const open = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const el = input.current;
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
      el.click();
    }
  };
  return (
    <span className={`datepick ${className ?? ''}`}>
      <button type="button" title={title} onPointerDown={(e) => e.stopPropagation()} onClick={open}>
        {children}
      </button>
      <input
        ref={input}
        type="date"
        tabIndex={-1}
        aria-label={title ?? 'Pick a date'}
        value={value}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => e.target.value && e.target.value !== value && onChange(e.target.value)}
      />
    </span>
  );
}

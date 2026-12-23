import { useLayoutEffect, useRef } from 'react';
import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from 'lucide-react';
import { CustomDatePicker } from '@/components/ui/CustomDatePicker';
import { CustomSelect, type SelectOption } from '@/components/ui/CustomSelect';
import { cn } from '@/lib/utils';
import { RATING_LABELS } from './constants';

export function Paper({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('space-y-4', className)}>
      {children}
    </div>
  );
}

export interface SectionNavItem {
  id: string;
  label: string;
}

export function SectionNav({ items }: { items: SectionNavItem[] }) {
  return (
    <nav aria-label="Form sections" className="bg-surface border border-border rounded-xl px-3 py-2 flex flex-wrap gap-1.5 shadow-xs">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          className="h-7 px-2.5 rounded-md text-xs font-medium text-fg-2 hover:text-accent-text hover:bg-accent-soft transition-colors cursor-pointer"
        >
          {item.label}
        </button>
      ))}
    </nav>
  );
}

export function FormBanner({
  kicker,
  title,
  subtitle,
  rightSlot,
}: {
  kicker: string;
  title: string;
  subtitle: string;
  rightSlot?: ReactNode;
}) {
  return (
    <header className="bg-surface border border-border rounded-xl p-5 sm:p-6 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 mb-2">
            <img
              src="/assets/reamarc-wordmark.png"
              alt="Reamarc"
              className="h-5 w-auto object-contain dark:brightness-110"
            />
            <span className="text-border-strong">·</span>
            <p className="text-[11px] font-semibold tracking-wider uppercase text-accent-text">{kicker}</p>
          </div>
          <h2 className="text-xl sm:text-2xl font-semibold text-fg tracking-tight">{title}</h2>
          <p className="text-sm text-fg-muted mt-1.5 max-w-3xl leading-relaxed">{subtitle}</p>
        </div>
        {rightSlot ? <div className="shrink-0">{rightSlot}</div> : null}
      </div>
    </header>
  );
}

export function Section({
  id,
  n,
  title,
  hint,
  badge,
  prevSection,
  nextSection,
  children,
}: {
  id?: string;
  n?: string;
  title: string;
  hint?: string;
  badge?: ReactNode;
  prevSection?: SectionNavItem;
  nextSection?: SectionNavItem;
  children: ReactNode;
}) {
  const scrollTo = (targetId: string) =>
    document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <section id={id} className="bg-surface border border-border rounded-xl overflow-hidden shadow-xs scroll-mt-4">
      <div className="px-5 py-3.5 border-b border-border bg-subtle/50 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          {n ? (
            <span className="inline-flex items-center justify-center h-6 min-w-6 px-1.5 rounded-md bg-accent-soft-2 text-accent-text text-xs font-semibold shrink-0">
              {n}
            </span>
          ) : null}
          <h3 className="text-sm font-semibold text-fg truncate">{title}</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {badge}
          {prevSection ? (
            <button
              type="button"
              onClick={() => scrollTo(prevSection.id)}
              title={`Go to ${prevSection.label}`}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-border-strong bg-surface text-[11px] font-medium text-fg-2 hover:text-accent-text hover:bg-accent-soft transition-colors cursor-pointer"
            >
              <ArrowUp className="h-3 w-3" />
              <span>{prevSection.label}</span>
            </button>
          ) : null}
          {nextSection ? (
            <button
              type="button"
              onClick={() => scrollTo(nextSection.id)}
              title={`Go to ${nextSection.label}`}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-border-strong bg-surface text-[11px] font-medium text-fg-2 hover:text-accent-text hover:bg-accent-soft transition-colors cursor-pointer"
            >
              <ArrowDown className="h-3 w-3" />
              <span>{nextSection.label}</span>
            </button>
          ) : null}
        </div>
      </div>
      <div className="p-5">
        {hint ? <p className="text-xs text-fg-muted mb-4 leading-relaxed">{hint}</p> : null}
        {children}
      </div>
    </section>
  );
}

export function Field({
  label,
  required,
  error,
  children,
  className,
}: {
  label: string;
  required?: boolean;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('block min-w-0', className)}>
      <span className="block text-xs font-medium text-fg-2 mb-1.5">
        {label}
        {required ? <span className="text-danger-fg ml-0.5">*</span> : null}
      </span>
      {children}
      {error ? <span className="block text-xs text-danger-fg mt-1">{error}</span> : null}
    </div>
  );
}

const inputClass =
  'w-full h-9 px-3 rounded-md border border-border-strong bg-canvas text-sm text-fg placeholder:text-fg-faint transition-colors focus:outline-none focus:border-ring-border focus:ring-2 focus:ring-ring disabled:bg-subtle disabled:text-fg-muted disabled:cursor-not-allowed';

const autoInputClass =
  'w-full min-h-9 px-3 py-1.5 rounded-md border border-border-strong bg-canvas text-sm text-fg leading-snug placeholder:text-fg-faint transition-colors focus:outline-none focus:border-ring-border focus:ring-2 focus:ring-ring disabled:bg-subtle disabled:text-fg-muted disabled:cursor-not-allowed resize-none overflow-hidden whitespace-pre-wrap break-words block';

const areaClass =
  'w-full min-h-[88px] px-3 py-2 rounded-md border border-border-strong bg-canvas text-sm text-fg placeholder:text-fg-faint transition-colors focus:outline-none focus:border-ring-border focus:ring-2 focus:ring-ring disabled:bg-subtle disabled:text-fg-muted disabled:cursor-not-allowed resize-y';

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn(inputClass, props.className)} />;
}

/** Single-line-looking text field that wraps onto the next line and grows vertically when text exceeds width. */
export function AutoTextInput({
  className,
  value,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      {...props}
      className={cn(autoInputClass, className)}
    />
  );
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn(areaClass, props.className)} />;
}

export function DateInput({
  value,
  onChange,
  disabled,
  placeholder = 'Select date',
  className,
  'aria-label': ariaLabel,
}: {
  value?: string | null;
  onChange?: (isoDate: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  'aria-label'?: string;
}) {
  return (
    <CustomDatePicker
      value={value || ''}
      onChange={(iso) => onChange?.(iso)}
      disabled={disabled}
      clearable={!disabled}
      placeholder={placeholder}
      className={className}
      aria-label={ariaLabel}
    />
  );
}

export function SelectInput({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  disabled,
  className,
  dropdownWidth = 'trigger',
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  dropdownWidth?: 'trigger' | 'wide' | 'auto';
  'aria-label'?: string;
}) {
  return (
    <CustomSelect
      value={value}
      onChange={onChange}
      options={options}
      placeholder={placeholder}
      disabled={disabled}
      size="default"
      dropdownWidth={dropdownWidth}
      className={className}
      aria-label={ariaLabel}
    />
  );
}

export function ChoiceRow({
  value,
  options,
  disabled,
  onChange,
}: {
  value: string;
  options: string[];
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const on = (value || '').toLowerCase() === opt.toLowerCase();
        return (
          <button
            key={opt}
            type="button"
            disabled={disabled}
            onClick={() => onChange(opt)}
            aria-pressed={on}
            className={cn(
              'inline-flex items-center gap-1.5 min-h-9 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors cursor-pointer select-none',
              on
                ? 'border-accent bg-accent-soft-2 text-accent-text'
                : 'border-border-strong bg-canvas text-fg-2 hover:bg-hover hover:text-fg',
              disabled && 'opacity-70 cursor-not-allowed hover:bg-canvas',
            )}
          >
            <span
              className={cn(
                'inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm border transition-colors',
                on ? 'border-accent bg-accent text-accent-fg' : 'border-border-strong bg-surface',
              )}
            >
              {on ? <Check className="h-2.5 w-2.5 stroke-[3]" /> : null}
            </span>
            {opt}
          </button>
        );
      })}
    </div>
  );
}

export function RatingPills({
  value,
  disabled,
  invalid,
  showSelectedLabel = false,
  onChange,
}: {
  value: number | null | undefined;
  disabled?: boolean;
  invalid?: boolean;
  showSelectedLabel?: boolean;
  onChange: (n: number | null) => void;
}) {
  const numVal = value != null && value !== ('' as unknown) ? Number(value) : null;
  const label = numVal && RATING_LABELS[numVal] ? RATING_LABELS[numVal] : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        className={cn(
          'inline-flex rounded-md border overflow-hidden bg-canvas',
          invalid ? 'border-danger-solid ring-2 ring-danger-bd' : 'border-border-strong',
        )}
      >
        {[1, 2, 3, 4, 5].map((n) => {
          const on = numVal === n;
          return (
            <button
              key={n}
              type="button"
              disabled={disabled}
              title={`${n} — ${RATING_LABELS[n]}`}
              aria-label={`Rate ${n} out of 5: ${RATING_LABELS[n]}`}
              aria-pressed={on}
              onClick={() => onChange(on ? null : n)}
              className={cn(
                'w-8 h-8 text-xs font-semibold border-r border-border-strong last:border-r-0 transition-colors cursor-pointer',
                on
                  ? 'bg-accent text-accent-fg'
                  : 'text-fg-2 hover:bg-accent-soft hover:text-accent-text',
                disabled && 'opacity-70 cursor-not-allowed',
              )}
            >
              {n}
            </button>
          );
        })}
      </div>
      {showSelectedLabel && label ? (
        <span className="text-xs font-medium text-accent-text">{label}</span>
      ) : null}
    </div>
  );
}

export function AddRowButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-3 inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-dashed border-border-strong text-xs font-medium text-accent-text hover:bg-accent-soft transition-colors cursor-pointer"
    >
      <Plus className="h-3.5 w-3.5" />
      {label}
    </button>
  );
}

export function RemoveRowButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="inline-flex items-center justify-center h-8 w-8 rounded-md text-fg-muted hover:text-danger-fg hover:bg-danger-bg transition-colors cursor-pointer shrink-0"
    >
      <Trash2 className="h-3.5 w-3.5" />
    </button>
  );
}

export function GridTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm border-collapse min-w-[600px]">
        <thead>
          <tr className="bg-subtle text-left border-b border-border">
            {headers.map((h, i) => (
              <th key={`${h}-${i}`} className="px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

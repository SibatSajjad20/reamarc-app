import React, { useState, useEffect, useId, useRef } from 'react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { Clock, ChevronDown, X, AlertCircle } from 'lucide-react';
import { cn } from '../../lib/utils';
import { IconButton, Button } from './button';

export interface CustomTimePickerProps {
  value: string; // 'HH:MM' (24-hour internally, e.g. '09:30' or '20:00')
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  id?: string;
  error?: React.ReactNode;
  disabled?: boolean;
  className?: string;
  required?: boolean;
  /** Shows an X beside the input to clear the value (optional times). */
  allowClear?: boolean;
  clearTitle?: string;
  align?: 'left' | 'right';
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  'aria-describedby'?: string;
}

const COMPLETE_24H = /^([01]\d|2[0-3]):[0-5]\d$/;

const HOURS_12 = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
const PERIODS: Array<'AM' | 'PM'> = ['AM', 'PM'];

function to24hParts(hhmm: string): { hour12: string; minute: string; period: 'AM' | 'PM' } {
  if (!COMPLETE_24H.test(hhmm)) {
    return { hour12: '09', minute: '00', period: 'AM' };
  }
  const [hStr, mStr] = hhmm.split(':');
  const h24 = Number(hStr);
  const period: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return {
    hour12: String(h12).padStart(2, '0'),
    minute: mStr,
    period,
  };
}

function from12hParts(hour12: string, minute: string, period: 'AM' | 'PM'): string {
  let h = Number(hour12) % 12;
  if (period === 'PM') h += 12;
  return `${String(h).padStart(2, '0')}:${minute}`;
}

export function format12hDisplay(hhmm: string): string {
  if (!COMPLETE_24H.test(hhmm)) return '';
  const { hour12, minute, period } = to24hParts(hhmm);
  return `${hour12}:${minute} ${period}`;
}

/**
 * Parses typed 12h or 24h time strings into 'HH:MM' (24-hour).
 * When allowCompact is true (on blur/Enter), also accepts 3-4 digit compact inputs like '930' or '2000'.
 */
export function parseFlexibleTimeInput(raw: string, allowCompact = false): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;

  // 12-hour: "8pm", "8 pm", "8:30pm", "08:30 pm", "12:15a"
  const m12 = s.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am?|pm?)$/);
  if (m12) {
    const h = Number(m12[1]);
    const min = m12[2] !== undefined ? Number(m12[2]) : 0;
    const isPm = m12[3].startsWith('p');
    if (h < 1 || h > 12 || min < 0 || min > 59) return null;
    let h24 = h % 12;
    if (isPm) h24 += 12;
    return `${String(h24).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  // 24-hour with separator: "20:00", "9:30", "09.30"
  const m24 = s.match(/^(\d{1,2})[:.](\d{2})$/);
  if (m24) {
    const h = Number(m24[1]);
    const min = Number(m24[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  // Compact digits on blur/Enter: "2000", "0930", "930"
  if (allowCompact) {
    const mc = s.match(/^(\d{3,4})$/);
    if (mc) {
      const digits = mc[1].padStart(4, '0');
      const h = Number(digits.slice(0, 2));
      const min = Number(digits.slice(2, 4));
      if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
        return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      }
    }
  }

  return null;
}

function getCurrentPktHHMM(): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());
  } catch {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

export const CustomTimePicker: React.FC<CustomTimePickerProps> = ({
  value,
  onChange,
  label,
  placeholder = 'hh:mm AM/PM',
  id,
  error,
  disabled = false,
  className = '',
  required = false,
  allowClear = false,
  clearTitle = 'Clear time',
  align = 'left',
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedby,
}) => {
  const generatedId = useId();
  const timeId = id || (label || error ? generatedId : undefined);
  const errorId = error && timeId ? `${timeId}-error` : undefined;

  const safeValue = COMPLETE_24H.test(value) ? value.slice(0, 5) : '';
  const { hour12, minute, period } = to24hParts(safeValue);

  const [isOpen, setIsOpen] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [draftText, setDraftText] = useState(() => format12hDisplay(safeValue));

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hourListRef = useRef<HTMLDivElement>(null);
  const minuteListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isFocused) {
      setDraftText(format12hDisplay(safeValue));
    }
  }, [safeValue, isFocused]);

  useEffect(() => {
    if (!isOpen) return;
    const raf = window.requestAnimationFrame(() => {
      const activeHour = hourListRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
      const activeMin = minuteListRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
      activeHour?.scrollIntoView({ block: 'center' });
      activeMin?.scrollIntoView({ block: 'center' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen, hour12, minute]);

  const commitValue = (nextHHMM: string) => {
    onChange(nextHHMM);
    setDraftText(format12hDisplay(nextHHMM));
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setDraftText(next);
    if (!next.trim() && allowClear) {
      onChange('');
      return;
    }
    const parsed = parseFlexibleTimeInput(next, false);
    if (parsed) {
      onChange(parsed);
    }
  };

  const handleInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    setIsFocused(false);
    const trimmed = draftText.trim();
    if (!trimmed) {
      if (allowClear) {
        onChange('');
        setDraftText('');
      } else {
        setDraftText(format12hDisplay(safeValue));
      }
      return;
    }
    const parsed = parseFlexibleTimeInput(trimmed, true);
    if (parsed) {
      commitValue(parsed);
    } else {
      setDraftText(format12hDisplay(safeValue));
    }
    // Keep popover state managed by Radix outside-click, unless tabbing away cleanly
    if (e.relatedTarget && !containerRef.current?.contains(e.relatedTarget as Node)) {
      // Do not force-close if moving focus into the portaled popover
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && !isOpen && !disabled) {
      e.preventDefault();
      setIsOpen(true);
      return;
    }
    if (e.key === 'Escape' && isOpen) {
      e.stopPropagation();
      setIsOpen(false);
      return;
    }
    if (e.key === 'Enter') {
      const parsed = parseFlexibleTimeInput(draftText, true);
      if (parsed) {
        e.preventDefault();
        commitValue(parsed);
        setIsOpen(false);
      } else if (!draftText.trim() && allowClear) {
        e.preventDefault();
        onChange('');
        setDraftText('');
        setIsOpen(false);
      }
    }
  };

  const handleSelectPart = (nextH: string, nextM: string, nextP: 'AM' | 'PM') => {
    const nextVal = from12hParts(nextH, nextM, nextP);
    commitValue(nextVal);
  };

  return (
    <div ref={containerRef} className={cn('text-left w-full', className)}>
      {label && (
        <label
          htmlFor={timeId}
          className="block text-label font-medium text-fg mb-1.5 flex items-center gap-1.5"
        >
          <Clock size={14} className="text-fg-muted" />
          <span>{label}</span>
        </label>
      )}

      <PopoverPrimitive.Root
        open={disabled ? false : isOpen}
        onOpenChange={(next) => {
          if (!disabled) setIsOpen(next);
        }}
      >
        <div className="flex items-center gap-1.5">
          <PopoverPrimitive.Anchor asChild>
            <div
              className={cn(
                'relative flex-1 min-w-0 flex items-center h-9 bg-surface border rounded-md shadow-xs transition-colors',
                error
                  ? 'border-danger-dot focus-within:border-danger-fg'
                  : 'border-border-strong hover:border-fg-muted/60 focus-within:border-accent',
                disabled && 'opacity-50 cursor-not-allowed',
                isOpen && 'border-accent'
              )}
            >
              <Clock
                size={15}
                className="ml-2.5 text-fg-muted shrink-0 pointer-events-none"
              />
              <input
                ref={inputRef}
                id={timeId}
                type="text"
                inputMode="text"
                autoComplete="off"
                required={required}
                disabled={disabled}
                placeholder={placeholder}
                value={isFocused ? draftText : format12hDisplay(safeValue)}
                onFocus={() => {
                  if (disabled) return;
                  setIsFocused(true);
                  setDraftText(format12hDisplay(safeValue));
                }}
                onClick={() => {
                  if (!disabled && !isOpen) {
                    setIsOpen(true);
                  }
                }}
                onChange={handleInputChange}
                onBlur={handleInputBlur}
                onKeyDown={handleInputKeyDown}
                aria-label={ariaLabel}
                aria-labelledby={ariaLabelledby}
                aria-invalid={Boolean(error) || ariaInvalid === true || ariaInvalid === 'true'}
                aria-describedby={error ? errorId : ariaDescribedby}
                className="w-full h-full px-2 bg-transparent text-ui font-numeric tabular-nums font-medium text-fg placeholder:text-fg-faint placeholder:font-normal focus:outline-none disabled:cursor-not-allowed"
              />
              <PopoverPrimitive.Trigger asChild>
                <button
                  type="button"
                  disabled={disabled}
                  tabIndex={-1}
                  aria-label="Open time selector"
                  onMouseDown={(e) => e.preventDefault()}
                  className="h-full px-2 text-fg-muted hover:text-fg flex items-center justify-center shrink-0 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronDown
                    size={14}
                    className={cn('transition-transform duration-150', isOpen && 'rotate-180 text-accent')}
                  />
                </button>
              </PopoverPrimitive.Trigger>
            </div>
          </PopoverPrimitive.Anchor>

          {allowClear && !disabled && (
            <IconButton
              variant="ghost"
              size="sm"
              icon={X}
              label={clearTitle}
              disabled={!safeValue}
              onClick={() => {
                onChange('');
                setDraftText('');
              }}
              className="h-9 w-9 text-fg-muted hover:text-danger-fg"
            />
          )}
        </div>

        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            align={align === 'right' ? 'end' : 'start'}
            sideOffset={6}
            collisionPadding={8}
            avoidCollisions
            onOpenAutoFocus={(e) => e.preventDefault()}
            className="z-[var(--z-popover,100)] w-[256px] p-2.5 bg-surface border border-border rounded-lg shadow-md select-none outline-none duration-150 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
          >
            {/* Column Headers */}
            <div className="grid grid-cols-[1fr_1fr_72px] gap-1.5 pb-1.5 mb-1.5 border-b border-border text-center">
              <span className="text-micro font-medium text-fg-muted uppercase tracking-wider">Hr</span>
              <span className="text-micro font-medium text-fg-muted uppercase tracking-wider">Min</span>
              <span className="text-micro font-medium text-fg-muted uppercase tracking-wider">Period</span>
            </div>

            {/* 3-Column Scrollable Time Grid */}
            <div className="grid grid-cols-[1fr_1fr_72px] gap-1.5 h-[204px]">
              {/* Hours */}
              <div
                ref={hourListRef}
                className="overflow-y-auto custom-scrollbar pr-0.5 space-y-0.5"
              >
                {HOURS_12.map((h) => {
                  const isSelected = Boolean(safeValue) && hour12 === h;
                  return (
                    <button
                      key={h}
                      type="button"
                      data-selected={isSelected ? 'true' : undefined}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectPart(h, minute, period)}
                      className={cn(
                        'w-full h-8 rounded-md text-small font-numeric tabular-nums flex items-center justify-center transition-colors cursor-pointer',
                        isSelected
                          ? 'bg-accent text-accent-fg font-semibold shadow-xs'
                          : 'text-fg hover:bg-hover'
                      )}
                    >
                      {h}
                    </button>
                  );
                })}
              </div>

              {/* Minutes */}
              <div
                ref={minuteListRef}
                className="overflow-y-auto custom-scrollbar pr-0.5 space-y-0.5 border-l border-border/60 pl-1"
              >
                {MINUTES_60.map((m) => {
                  const isSelected = Boolean(safeValue) && minute === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      data-selected={isSelected ? 'true' : undefined}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectPart(hour12, m, period)}
                      className={cn(
                        'w-full h-8 rounded-md text-small font-numeric tabular-nums flex items-center justify-center transition-colors cursor-pointer',
                        isSelected
                          ? 'bg-accent text-accent-fg font-semibold shadow-xs'
                          : 'text-fg hover:bg-hover'
                      )}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>

              {/* AM / PM */}
              <div className="space-y-1 border-l border-border/60 pl-1.5">
                {PERIODS.map((p) => {
                  const isSelected = Boolean(safeValue) && period === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectPart(hour12, minute, p)}
                      className={cn(
                        'w-full h-9 rounded-md text-small font-semibold flex items-center justify-center transition-colors cursor-pointer',
                        isSelected
                          ? 'bg-accent-soft-2 text-accent-text border border-accent'
                          : 'text-fg bg-subtle/50 hover:bg-hover border border-transparent'
                      )}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quick Actions Footer */}
            <div className="flex items-center justify-between pt-2 mt-2 border-t border-border">
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => commitValue(getCurrentPktHHMM())}
                  className="h-7 px-2 text-small text-accent hover:text-accent font-medium"
                >
                  Now
                </Button>
                {allowClear && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onChange('');
                      setDraftText('');
                      setIsOpen(false);
                    }}
                    className="h-7 px-2 text-small"
                  >
                    Clear
                  </Button>
                )}
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setIsOpen(false)}
                className="h-7 px-2.5 text-small"
              >
                Done
              </Button>
            </div>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>

      {error && (
        <p
          id={errorId}
          role="alert"
          className="text-small text-danger-fg flex items-center gap-1.5 mt-1"
        >
          <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
};

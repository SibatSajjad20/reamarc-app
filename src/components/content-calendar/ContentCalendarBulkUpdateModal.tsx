import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, PencilLine } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { CustomSelect } from '../ui/CustomSelect';
import { CustomDatePicker } from '../ui/CustomDatePicker';
import { RadioGroup, RadioCard } from '../ui/radio-group';
import { contentCalendarService } from '../../services/contentCalendarService';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { canUserEditItem } from '../../utils/contentCalendarWorkflow';
import type {
  BulkChannelsMode,
  BulkMergePolicy,
  BulkNotesMode,
  ContentCalendarConstants,
  ContentCalendarItem,
} from '../../types/contentCalendar';
import { PIPELINE_STAGES } from '../../types/contentCalendar';

export const CHANNEL_OPTIONS = ['instagram', 'facebook', 'tiktok', 'linkedin', 'meta', 'google'] as const;

export type BulkFieldKind = 'text' | 'textarea' | 'select' | 'date' | 'channels' | 'client';

export interface BulkFieldDef {
  key: string;
  label: string;
  group: string;
  kind: BulkFieldKind;
  clearable?: boolean;
  risk?: string;
  constantsKey?: keyof ContentCalendarConstants;
}

export const BULK_UPDATE_FIELDS: BulkFieldDef[] = [
  {
    key: 'stage',
    label: 'Pipeline Stage',
    group: 'Workflow',
    kind: 'select',
    constantsKey: 'pipeline_stages',
    risk: 'This jumps the workflow. Owner and approval status follow the new stage. Only admins can apply it; other roles are skipped.',
  },
  { key: 'client_name', label: 'Client', group: 'Definition', kind: 'client', risk: 'Changing client reassigns serials on every selected row.' },
  { key: 'campaign_type', label: 'Campaign Type', group: 'Definition', kind: 'select', constantsKey: 'campaign_types' },
  { key: 'creative_type', label: 'Creative Type', group: 'Definition', kind: 'select', constantsKey: 'creative_types' },
  { key: 'content_type', label: 'Content Type', group: 'Definition', kind: 'select', constantsKey: 'content_types' },
  { key: 'creative_category', label: 'Category', group: 'Definition', kind: 'select', constantsKey: 'creative_categories' },
  { key: 'content_pillar', label: 'Content Pillar', group: 'Definition', kind: 'select', constantsKey: 'content_pillars' },
  { key: 'content_concept', label: 'Content Concept', group: 'Definition', kind: 'text', risk: 'Every selected row will share the same title.' },
  { key: 'offer', label: 'Offer', group: 'Definition', kind: 'select', constantsKey: 'offers' },
  { key: 'cta', label: 'CTA', group: 'Production', kind: 'select', constantsKey: 'ctas' },
  { key: 'production_direction', label: 'Production Direction', group: 'Production', kind: 'textarea', clearable: true },
  { key: 'primary_text', label: 'Primary Text', group: 'Production', kind: 'textarea', clearable: true },
  { key: 'headlines_hooks', label: 'Headlines / Hooks', group: 'Production', kind: 'textarea', clearable: true },
  { key: 'content_on_creative', label: 'Content On Creative', group: 'Production', kind: 'textarea', clearable: true },
  { key: 'captions_hashtags', label: 'Captions / Hashtags', group: 'Production', kind: 'textarea', clearable: true },
  { key: 'design_due', label: 'Design Due', group: 'Schedule', kind: 'date', clearable: true },
  { key: 'publish_date', label: 'Publish Date', group: 'Schedule', kind: 'date', clearable: true },
  { key: 'channels', label: 'Channels', group: 'Schedule', kind: 'channels', clearable: true },
  { key: 'draft_preview_link', label: 'Draft Preview Link', group: 'Assets', kind: 'text', clearable: true },
  { key: 'final_asset_link', label: 'Final Asset Link', group: 'Assets', kind: 'text', clearable: true },
  { key: 'setup_status', label: 'Setup Status', group: 'Status', kind: 'select', constantsKey: 'setup_statuses' },
  { key: 'notes', label: 'Notes', group: 'Status', kind: 'textarea', clearable: true },
];

const GROUPS = ['Workflow', 'Definition', 'Production', 'Schedule', 'Assets', 'Status'];
const LAST_JOB_KEY = 'reamarc_cc_last_bulk_update';

export function readLastBulkJob(): { jobId: string } | null {
  try {
    const raw = sessionStorage.getItem(LAST_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { jobId?: string };
    return parsed.jobId ? { jobId: parsed.jobId } : null;
  } catch {
    return null;
  }
}

export function writeLastBulkJob(jobId: string | null | undefined) {
  try {
    if (!jobId) sessionStorage.removeItem(LAST_JOB_KEY);
    else sessionStorage.setItem(LAST_JOB_KEY, JSON.stringify({ jobId }));
  } catch {}
}

function mixedHint(items: ContentCalendarItem[], key: string): string {
  const values = items.map((it) => {
    const v = (it as Record<string, unknown>)[key];
    if (Array.isArray(v)) return v.join(', ');
    return String(v ?? '').trim();
  });
  const unique = Array.from(new Set(values));
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0] ? `Current: ${unique[0]}` : 'Currently empty';
  return `Mixed (${unique.length} values)`;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  selectedItems: ContentCalendarItem[];
  constants: ContentCalendarConstants | null;
  activeClients: { id: string; name: string }[];
}

export const ContentCalendarBulkUpdateModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onSuccess,
  selectedItems,
  constants,
  activeClients,
}) => {
  const { addToast } = useToast();
  const { user } = useAuth();
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [clears, setClears] = useState<Record<string, boolean>>({});
  const [mergePolicy, setMergePolicy] = useState<BulkMergePolicy>('overwrite');
  const [notesMode, setNotesMode] = useState<BulkNotesMode>('replace');
  const [channelsMode, setChannelsMode] = useState<BulkChannelsMode>('replace');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setEnabled({});
    setValues({});
    setClears({});
    setMergePolicy('overwrite');
    setNotesMode('replace');
    setChannelsMode('replace');
  }, [isOpen, selectedItems]);

  const editableCount = useMemo(
    () => selectedItems.filter((it) => canUserEditItem(user as never, it)).length,
    [selectedItems, user],
  );
  const skipCount = selectedItems.length - editableCount;
  const enabledFields = BULK_UPDATE_FIELDS.filter((f) => enabled[f.key]);
  const riskNotes = enabledFields.map((f) => f.risk).filter(Boolean);

  const selectOptions = (field: BulkFieldDef) => {
    if (field.kind === 'client') {
      return activeClients.map((c) => ({ value: c.name, label: c.name }));
    }
    const raw = field.constantsKey ? ((constants?.[field.constantsKey] as string[] | undefined) || []) : [];
    const fallback =
      field.key === 'content_type'
        ? ['Scheduled', 'Runtime']
        : field.key === 'creative_category'
          ? ['Organic Creative', 'Ad Creative']
          : field.key === 'stage'
            ? [...PIPELINE_STAGES]
            : [];
    return (raw.length ? raw : fallback).map((v) => ({ value: v, label: v }));
  };

  const setValue = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  const toggleField = (key: string, on: boolean) => {
    setEnabled((prev) => ({ ...prev, [key]: on }));
    if (!on) {
      setClears((prev) => ({ ...prev, [key]: false }));
    }
  };

  const handleApply = async () => {
    if (enabledFields.length === 0) {
      addToast('Nothing selected', 'Tick the fields you want to change.', 'info');
      return;
    }
    const changes: Record<string, unknown> = {};
    const clearFields: string[] = [];
    for (const field of enabledFields) {
      if (clears[field.key]) {
        clearFields.push(field.key);
        continue;
      }
      const value = values[field.key];
      if (field.kind === 'channels') {
        const list = Array.isArray(value) ? value : [];
        if (list.length === 0) {
          addToast('Channels needed', 'Pick at least one channel, or use Clear.', 'info');
          return;
        }
        changes.channels = list;
        continue;
      }
      if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
        addToast('Value needed', `Enter a value for ${field.label}, or mark it to clear.`, 'info');
        return;
      }
      changes[field.key] = typeof value === 'string' ? value.trim() : value;
    }
    setSaving(true);
    try {
      const res = await contentCalendarService.bulkUpdate({
        ids: selectedItems.map((it) => it.id),
        changes,
        clear_fields: clearFields,
        merge_policy: mergePolicy,
        notes_mode: notesMode,
        channels_mode: channelsMode,
      });
      if (res.can_revert && res.job_id) writeLastBulkJob(res.job_id);
      const skipped = res.skipped?.length ?? 0;
      addToast(
        skipped ? 'Update finished with skips' : 'Updated',
        `${res.updated_count} updated${skipped ? `, ${skipped} skipped` : ''}.`,
        skipped ? 'warning' : 'success',
      );
      onSuccess();
      onClose();
    } catch (err: any) {
      addToast('Update failed', err?.message || 'Could not update campaigns', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent maxWidth="lg" fullScreenOnMobile>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PencilLine className="w-4 h-4" />
            Update {selectedItems.length} selected
          </DialogTitle>
          <DialogDescription>
            Only ticked fields are written. Serial stays unique. Pipeline stage is an admin jump and updates owner plus approval with it.
          </DialogDescription>
        </DialogHeader>

        <div className="px-5 py-4 overflow-y-auto space-y-4">
          <div className="rounded-md border border-border bg-subtle/40 px-3 py-2 text-xs text-fg-muted">
            {editableCount} of {selectedItems.length} look editable for you
            {skipCount > 0 ? ` · ${skipCount} will be skipped (stage or permission)` : ''}.
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <RadioGroup
              value={mergePolicy}
              onValueChange={(v) => setMergePolicy(v as BulkMergePolicy)}
              className="sm:col-span-3 grid gap-2 sm:grid-cols-2"
            >
              <RadioCard
                value="overwrite"
                title="Overwrite"
                description="Replace the value on every selected row"
              />
              <RadioCard
                value="fill_blanks"
                title="Fill blanks only"
                description="Skip rows that already have a value"
              />
            </RadioGroup>
          </div>

          {GROUPS.map((group) => {
            const fields = BULK_UPDATE_FIELDS.filter((f) => f.group === group);
            return (
              <div key={group} className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{group}</div>
                <div className="space-y-2">
                  {fields.map((field) => {
                    const on = Boolean(enabled[field.key]);
                    const clearing = Boolean(clears[field.key]);
                    return (
                      <div key={field.key} className="rounded-md border border-border p-2.5 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <Checkbox
                            checked={on}
                            onCheckedChange={(v) => toggleField(field.key, v === true)}
                            label={field.label}
                            description={mixedHint(selectedItems, field.key)}
                          />
                          {on && field.clearable && (
                            <Button
                              type="button"
                              size="sm"
                              variant={clearing ? 'secondary' : 'ghost'}
                              onClick={() => setClears((prev) => ({ ...prev, [field.key]: !clearing }))}
                            >
                              {clearing ? 'Will clear' : 'Clear'}
                            </Button>
                          )}
                        </div>
                        {on && !clearing && (
                          <FieldEditor
                            field={field}
                            value={values[field.key]}
                            onChange={(v) => setValue(field.key, v)}
                            options={selectOptions(field)}
                            notesMode={notesMode}
                            onNotesMode={setNotesMode}
                            channelsMode={channelsMode}
                            onChannelsMode={setChannelsMode}
                          />
                        )}
                        {on && field.risk && (
                          <p className="text-xs text-warning-fg flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                            {field.risk}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {riskNotes.length > 0 && (
            <p className="text-xs text-fg-muted">
              Revert is available after this run until you refresh and clear it, or until the job is reverted.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void handleApply()} disabled={saving || selectedItems.length === 0}>
            {saving ? 'Updating…' : `Apply to ${selectedItems.length}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const FieldEditor: React.FC<{
  field: BulkFieldDef;
  value: unknown;
  onChange: (value: unknown) => void;
  options: { value: string; label: string }[];
  notesMode: BulkNotesMode;
  onNotesMode: (mode: BulkNotesMode) => void;
  channelsMode: BulkChannelsMode;
  onChannelsMode: (mode: BulkChannelsMode) => void;
}> = ({ field, value, onChange, options, notesMode, onNotesMode, channelsMode, onChannelsMode }) => {
  if (field.kind === 'select' || field.kind === 'client') {
    return (
      <CustomSelect
        value={String(value || '')}
        onChange={onChange}
        options={options}
        placeholder={`Choose ${field.label.toLowerCase()}`}
        searchable={options.length > 8}
        size="sm"
      />
    );
  }
  if (field.kind === 'date') {
    return (
      <CustomDatePicker
        value={String(value || '')}
        onChange={onChange}
        clearable
        offDayMode="none"
      />
    );
  }
  if (field.kind === 'channels') {
    const selected = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="space-y-2">
        <RadioGroup
          value={channelsMode}
          onValueChange={(v) => onChannelsMode(v as BulkChannelsMode)}
          className="grid grid-cols-2 gap-2"
        >
          <RadioCard value="replace" title="Replace" description="Set exactly these channels" />
          <RadioCard value="add" title="Add" description="Keep existing, add missing" />
        </RadioGroup>
        <div className="flex flex-wrap gap-2">
          {CHANNEL_OPTIONS.map((ch) => {
            const on = selected.includes(ch);
            return (
              <Button
                key={ch}
                type="button"
                size="sm"
                variant={on ? 'secondary' : 'ghost'}
                onClick={() => {
                  onChange(on ? selected.filter((x) => x !== ch) : [...selected, ch]);
                }}
              >
                {ch}
              </Button>
            );
          })}
        </div>
      </div>
    );
  }
  if (field.key === 'notes') {
    return (
      <div className="space-y-2">
        <RadioGroup
          value={notesMode}
          onValueChange={(v) => onNotesMode(v as BulkNotesMode)}
          className="grid grid-cols-2 gap-2"
        >
          <RadioCard value="replace" title="Replace" description="Overwrite the notes field" />
          <RadioCard value="append" title="Append" description="Add a paragraph under existing notes" />
        </RadioGroup>
        <textarea
          className="w-full min-h-[88px] rounded-md border border-border bg-surface px-2.5 py-2 text-sm"
          value={String(value || '')}
          onChange={(e) => onChange(e.target.value)}
          placeholder={notesMode === 'append' ? 'Text to add' : 'New notes'}
        />
      </div>
    );
  }
  if (field.kind === 'textarea') {
    return (
      <textarea
        className="w-full min-h-[72px] rounded-md border border-border bg-surface px-2.5 py-2 text-sm"
        value={String(value || '')}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.label}
      />
    );
  }
  return (
    <input
      className="w-full rounded-md border border-border bg-surface px-2.5 py-2 text-sm"
      value={String(value || '')}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.label}
    />
  );
};

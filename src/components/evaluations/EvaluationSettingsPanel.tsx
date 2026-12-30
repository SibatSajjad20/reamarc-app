import { useMemo, useState } from 'react';
import { Check, Plus, Save, Search, Trash2, UserPlus, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusPill } from '@/components/ui/StatusPill';
import type {
  EvaluationSettingsPayload,
  EvaluationSettingsPerson,
  EvaluationTeamLeadConfig,
} from '@/services/evaluationService';
import { cn } from '@/lib/utils';

interface Props {
  settings: EvaluationSettingsPayload | null;
  loading: boolean;
  saving: boolean;
  onSave: (teamLeads: EvaluationTeamLeadConfig[]) => Promise<void>;
  onRefresh: () => Promise<void>;
}

function personSubtitle(p: EvaluationSettingsPerson): string {
  const parts = [p.designation || p.role, p.department].filter(Boolean);
  return parts.join(' · ');
}

export function EvaluationSettingsPanel({
  settings,
  loading,
  saving,
  onSave,
  onRefresh,
}: Props) {
  const [draftLeads, setDraftLeads] = useState<EvaluationTeamLeadConfig[] | null>(null);
  const [selectedLeadToAdd, setSelectedLeadToAdd] = useState('');
  const [memberSearchByLead, setMemberSearchByLead] = useState<Record<string, string>>({});
  const [expandedLeadId, setExpandedLeadId] = useState<string | null>(null);

  const serverLeads = settings?.team_leads || [];
  const people = settings?.people || [];
  const teamLeads = draftLeads ?? serverLeads;
  const dirty = draftLeads !== null;

  const peopleById = useMemo(() => {
    const map = new Map<string, EvaluationSettingsPerson>();
    for (const p of people) {
      map.set(p.id, p);
    }
    return map;
  }, [people]);

  const leadIdSet = useMemo(() => new Set(teamLeads.map((t) => t.lead_user_id)), [teamLeads]);

  const availableLeads = useMemo(
    () => people.filter((p) => !leadIdSet.has(p.id)),
    [people, leadIdSet],
  );

  // Track which lead(s) each member is currently assigned to for helpful UI hints.
  const memberToLeadNames = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const entry of teamLeads) {
      const leadName = peopleById.get(entry.lead_user_id)?.full_name || entry.lead_user_id;
      for (const mid of entry.member_ids) {
        const list = map.get(mid) || [];
        list.push(leadName);
        map.set(mid, list);
      }
    }
    return map;
  }, [teamLeads, peopleById]);

  const mutate = (updater: (prev: EvaluationTeamLeadConfig[]) => EvaluationTeamLeadConfig[]) => {
    setDraftLeads((prev) => updater(prev ?? serverLeads));
  };

  const handleAddLead = () => {
    if (!selectedLeadToAdd || leadIdSet.has(selectedLeadToAdd)) return;
    mutate((prev) => [...prev, { lead_user_id: selectedLeadToAdd, member_ids: [] }]);
    setExpandedLeadId(selectedLeadToAdd);
    setSelectedLeadToAdd('');
  };

  const handleRemoveLead = (leadId: string) => {
    mutate((prev) => prev.filter((item) => item.lead_user_id !== leadId));
    if (expandedLeadId === leadId) setExpandedLeadId(null);
  };

  const handleToggleMember = (leadId: string, memberId: string) => {
    mutate((prev) =>
      prev.map((item) => {
        if (item.lead_user_id !== leadId) return item;
        const exists = item.member_ids.includes(memberId);
        return {
          ...item,
          member_ids: exists
            ? item.member_ids.filter((id) => id !== memberId)
            : [...item.member_ids, memberId],
        };
      }),
    );
  };

  const handleClearMembers = (leadId: string) => {
    mutate((prev) =>
      prev.map((item) =>
        item.lead_user_id === leadId ? { ...item, member_ids: [] } : item,
      ),
    );
  };

  const handleSave = async () => {
    await onSave(teamLeads);
    setDraftLeads(null);
  };

  if (loading && !settings) {
    return (
      <div className="bg-surface border border-border rounded-xl p-10 text-center text-sm text-fg-muted">
        Loading evaluation team settings…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-surface border border-border rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">Team Leads &amp; Reporting Members</h2>
              <StatusPill
                variant={settings?.configured ? 'success' : 'neutral'}
                label={settings?.configured ? 'Custom assignments active' : 'Using department defaults'}
              />
              {dirty && <StatusPill variant="accent" label="Unsaved changes" />}
            </div>
            <p className="text-xs text-fg-muted mt-1">
              Choose who fills a team evaluation form and exactly which employees appear under each team lead.
              Team leads with 0 assigned members are accepted and their team form becomes optional.
            </p>
            {settings?.updated_at && (
              <p className="text-[11px] text-fg-faint mt-1">
                Last updated by {settings.updated_by || 'Admin'} on{' '}
                {new Date(settings.updated_at).toLocaleString()}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {dirty && (
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => setDraftLeads(null)}
              >
                Discard
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={loading || saving}
              onClick={() => {
                setDraftLeads(null);
                void onRefresh();
              }}
            >
              Refresh
            </Button>
            <Button
              size="sm"
              icon={Save}
              loading={saving}
              loadingText="Saving…"
              disabled={loading || (!dirty && Boolean(settings?.configured))}
              onClick={() => void handleSave()}
            >
              Save settings
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-border">
          <div className="flex-1 min-w-[220px]">
            <select
              aria-label="Select employee to add as team lead"
              value={selectedLeadToAdd}
              onChange={(e) => setSelectedLeadToAdd(e.target.value)}
              className="w-full h-9 rounded-md border border-border-strong bg-canvas px-3 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-accent/30"
            >
              <option value="">Select an employee to designate as Team Lead…</option>
              {availableLeads.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                  {personSubtitle(p) ? ` — ${personSubtitle(p)}` : ''}
                </option>
              ))}
            </select>
          </div>
          <Button
            size="sm"
            variant="outline"
            icon={UserPlus}
            disabled={!selectedLeadToAdd || saving}
            onClick={handleAddLead}
          >
            Add team lead
          </Button>
        </div>
      </div>

      {teamLeads.length === 0 ? (
        <div className="bg-surface border border-dashed border-border-strong rounded-xl p-10 text-center">
          <Users className="h-6 w-6 text-fg-muted mx-auto mb-2" />
          <p className="text-sm font-medium text-fg">No team leads configured</p>
          <p className="text-xs text-fg-muted mt-1">
            Add a team lead above to assign reporting members, or save with no team leads if only self-evaluations are needed.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {teamLeads.map((entry) => {
            const lead = peopleById.get(entry.lead_user_id);
            const leadName = lead?.full_name || entry.lead_user_id;
            const search = (memberSearchByLead[entry.lead_user_id] || '').trim().toLowerCase();
            const isExpanded = expandedLeadId === entry.lead_user_id;
            const candidateMembers = people.filter((p) => {
              if (p.id === entry.lead_user_id) return false;
              if (!search) return true;
              const hay = `${p.full_name} ${p.email || ''} ${p.department || ''} ${p.designation || ''}`.toLowerCase();
              return hay.includes(search);
            });

            return (
              <div
                key={entry.lead_user_id}
                className="bg-surface border border-border rounded-xl overflow-hidden"
              >
                <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-fg">{leadName}</h3>
                      <StatusPill
                        variant={entry.member_ids.length > 0 ? 'accent' : 'neutral'}
                        label={
                          entry.member_ids.length > 0
                            ? `${entry.member_ids.length} member${entry.member_ids.length === 1 ? '' : 's'}`
                            : '0 members · Optional'
                        }
                      />
                    </div>
                    <p className="text-xs text-fg-muted mt-0.5">
                      {lead ? personSubtitle(lead) || lead.email || 'Active employee' : 'Unknown user'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      icon={Plus}
                      onClick={() =>
                        setExpandedLeadId((cur) =>
                          cur === entry.lead_user_id ? null : entry.lead_user_id,
                        )
                      }
                    >
                      {isExpanded ? 'Done selecting' : 'Manage members'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={Trash2}
                      disabled={saving}
                      onClick={() => handleRemoveLead(entry.lead_user_id)}
                    >
                      Remove
                    </Button>
                  </div>
                </div>

                <div className="px-5 pb-4">
                  {entry.member_ids.length === 0 ? (
                    <p className="text-xs text-fg-muted italic">
                      No team members assigned. This team lead can still submit their self-evaluation; the team evaluation form is optional.
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {entry.member_ids.map((mid) => {
                        const member = peopleById.get(mid);
                        return (
                          <span
                            key={mid}
                            className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-md bg-subtle border border-border text-xs font-medium text-fg"
                          >
                            <span>{member?.full_name || mid}</span>
                            {member?.department && (
                              <span className="text-[11px] text-fg-muted">({member.department})</span>
                            )}
                            <button
                              type="button"
                              aria-label={`Remove ${member?.full_name || mid}`}
                              onClick={() => handleToggleMember(entry.lead_user_id, mid)}
                              className="p-0.5 rounded hover:bg-hover text-fg-muted hover:text-fg cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => handleClearMembers(entry.lead_user_id)}
                        className="text-xs text-fg-muted hover:text-fg underline ml-1 cursor-pointer"
                      >
                        Clear all
                      </button>
                    </div>
                  )}
                </div>

                {isExpanded && (
                  <div className="px-5 py-4 bg-subtle/40 border-t border-border space-y-3">
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={memberSearchByLead[entry.lead_user_id] || ''}
                        onChange={(e) =>
                          setMemberSearchByLead((prev) => ({
                            ...prev,
                            [entry.lead_user_id]: e.target.value,
                          }))
                        }
                        placeholder="Search employees by name, email, or department…"
                        className="w-full h-8 pl-8 pr-3 rounded-md border border-border-strong bg-canvas text-xs text-fg placeholder:text-fg-faint focus:outline-none focus:ring-2 focus:ring-accent/30"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-64 overflow-y-auto custom-scrollbar pr-1">
                      {candidateMembers.map((p) => {
                        const checked = entry.member_ids.includes(p.id);
                        const otherLeads = (memberToLeadNames.get(p.id) || []).filter(
                          (name) => name !== leadName,
                        );
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => handleToggleMember(entry.lead_user_id, p.id)}
                            className={cn(
                              'flex items-start gap-2.5 p-2.5 rounded-lg border text-left transition-colors cursor-pointer',
                              checked
                                ? 'border-accent bg-accent/10 text-fg'
                                : 'border-border bg-surface text-fg-2 hover:bg-hover',
                            )}
                          >
                            <span
                              className={cn(
                                'mt-0.5 h-4 w-4 rounded border flex items-center justify-center shrink-0',
                                checked
                                  ? 'bg-accent border-accent text-accent-fg'
                                  : 'border-border-strong bg-canvas',
                              )}
                            >
                              {checked && <Check className="h-3 w-3" />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-xs font-medium text-fg truncate">
                                {p.full_name}
                              </span>
                              <span className="block text-[11px] text-fg-muted truncate">
                                {personSubtitle(p) || p.email || '—'}
                              </span>
                              {otherLeads.length > 0 && (
                                <span className="block text-[10px] text-fg-faint truncate mt-0.5">
                                  Also under: {otherLeads.join(', ')}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                      {candidateMembers.length === 0 && (
                        <p className="col-span-full text-xs text-fg-muted py-4 text-center">
                          No matching employees found.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, Eye, EyeOff, FileText, RotateCcw, Trash2, Upload } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/button';
import { StatusPill } from '@/components/ui/StatusPill';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { evaluationService, type EvaluationSettingsPayload, type EvaluationTeamLeadConfig } from '@/services/evaluationService';
import { ApiError } from '@/services/apiClient';
import { SelfEvaluationForm } from '@/components/evaluations/SelfEvaluationForm';
import { TeamEvaluationForm } from '@/components/evaluations/TeamEvaluationForm';
import { EvaluationSettingsPanel } from '@/components/evaluations/EvaluationSettingsPanel';
import { SELF_KEYS, TEAM_KEYS } from '@/components/evaluations/constants';
import { cn } from '@/lib/utils';

function errMsg(e: unknown) {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong';
}

function statusVariant(status?: string) {
  const s = (status || '').toLowerCase();
  if (s === 'submitted' || s === 'on track') return 'success' as const;
  if (s === 'monitor' || s === 'draft') return 'warning' as const;
  if (s.includes('follow')) return 'danger' as const;
  return 'neutral' as const;
}

function countMissingRatings(formType: 'self' | 'team', answers: Record<string, any>): string | null {
  if (formType === 'self') {
    const ratings = answers.competency_ratings || {};
    const missing = SELF_KEYS.filter((c) => {
      const v = Number(ratings[c.key]);
      return !Number.isFinite(v) || v < 1 || v > 5;
    }).length;
    const overall = Number(answers.overall_self_rating);
    const missingOverall = !Number.isFinite(overall) || overall < 1 || overall > 5;
    if (missing > 0 || missingOverall) {
      const parts: string[] = [];
      if (missing > 0) parts.push(`${missing} competency rating${missing === 1 ? '' : 's'}`);
      if (missingOverall) parts.push('overall self-rating');
      return `Please complete ${parts.join(' and ')} before submitting.`;
    }
    return null;
  }

  const members: any[] = answers.members || [];
  if (members.length === 0) {
    return null;
  }
  let missingCount = 0;
  for (const m of members) {
    const ratings = m?.ratings || {};
    for (const c of TEAM_KEYS) {
      const v = Number(ratings[c.key]);
      if (!Number.isFinite(v) || v < 1 || v > 5) missingCount += 1;
    }
  }
  if (missingCount > 0) {
    return `Please complete ${missingCount} missing team member rating${missingCount === 1 ? '' : 's'} before submitting.`;
  }
  return null;
}

export function EvaluationsView() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const role = (user?.role || '').toLowerCase();
  const isAdmin = role === 'admin' || role === 'super_admin';
  const canReview = isAdmin || role === 'hr' || role === 'operations';
  const canFill = !isAdmin && role !== 'client';

  const [cycle, setCycle] = useState<any>(null);
  const isLead = Boolean(cycle?.is_team_lead ?? role === 'team_lead');
  const [tab, setTab] = useState<'form' | 'team' | 'inbox' | 'summary' | 'settings'>(isAdmin ? 'inbox' : 'form');
  const [settingsData, setSettingsData] = useState<EvaluationSettingsPayload | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [answers, setAnswers] = useState<any>({});
  const [status, setStatus] = useState<string>('draft');
  const [dirty, setDirty] = useState(false);
  const [autosaveState, setAutosaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [prefillContext, setPrefillContext] = useState<any>(null);
  const [autofilling, setAutofilling] = useState(false);
  const [showValidation, setShowValidation] = useState(false);
  const [formLoading, setFormLoading] = useState(false);
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const [inboxData, setInboxData] = useState<any>(null);
  const [openDoc, setOpenDoc] = useState<any>(null);
  const [comment, setComment] = useState('');
  const [reviewScore, setReviewScore] = useState('');
  const [report, setReport] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [availableCycles, setAvailableCycles] = useState<string[]>([]);
  const [uploadedPdf, setUploadedPdf] = useState<{ path: string; name: string } | null>(null);
  const [myPdfPreviewUrl, setMyPdfPreviewUrl] = useState<string | null>(null);
  const [showMyPdfPreview, setShowMyPdfPreview] = useState(false);
  const [inboxPdfPreviewUrl, setInboxPdfPreviewUrl] = useState<string | null>(null);

  const cycleKey = cycle?.cycle_key as string | undefined;
  const windowOpen = Boolean(cycle?.is_open);
  const locked = !windowOpen;

  const loadCycle = useCallback(async (targetCycle?: string) => {
    const c = await evaluationService.getCycle(targetCycle);
    setCycle(c);
    return c;
  }, []);

  const loadForm = useCallback(async (formType: string) => {
    setFormLoading(true);
    setShowValidation(false);
    try {
      const doc = await evaluationService.getMine(formType);
      setAnswers(doc.answers || {});
      setStatus(doc.status || 'draft');
      setDirty(false);
      setOpenDoc(null);
      if (doc.uploaded_pdf_path) {
        setUploadedPdf({ path: doc.uploaded_pdf_path, name: doc.uploaded_pdf_name || 'evaluation.pdf' });
      } else {
        setUploadedPdf(null);
        setShowMyPdfPreview(false);
      }
    } finally {
      setFormLoading(false);
    }
  }, []);

  const loadInbox = useCallback(async (key?: string) => {
    const data = await evaluationService.inbox(key);
    setInboxData(data);
    return data;
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const data = await evaluationService.getSettings();
      setSettingsData(data);
      return data;
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  const handleSaveSettings = async (teamLeads: EvaluationTeamLeadConfig[]) => {
    setSettingsSaving(true);
    try {
      const updated = await evaluationService.saveSettings(teamLeads);
      setSettingsData(updated);
      addToast('Settings saved', 'Team lead and member assignments updated.', 'success');
      if (canReview) {
        await loadInbox(cycleKey);
      }
    } catch (e) {
      addToast('Could not save settings', errMsg(e), 'error');
      throw e;
    } finally {
      setSettingsSaving(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        let initialCycle: string | undefined;
        try {
          initialCycle = sessionStorage.getItem('eval_selected_cycle') || undefined;
          if (initialCycle) sessionStorage.removeItem('eval_selected_cycle');
        } catch {
          /* ignore */
        }
        const c = await loadCycle(initialCycle);
        if (canReview) {
          evaluationService
            .listCycles()
            .then((res) => {
              if (Array.isArray(res?.cycles) && res.cycles.length > 0) {
                setAvailableCycles(res.cycles);
              }
            })
            .catch(() => undefined);
        }
        if (isAdmin) {
          setTab('inbox');
          await loadInbox(c.cycle_key);
        } else {
          await loadForm('self');
        }
        if (canFill) {
          evaluationService
            .getPrefillContext(c.cycle_key)
            .then((ctx) => setPrefillContext(ctx))
            .catch(() => undefined);
        }
        if (canReview) {
          try {
            const existing = await evaluationService.getReport(c.cycle_key);
            setReport(existing.report || existing);
          } catch {
            /* no report yet */
          }
        }
      } catch (e) {
        addToast('Evaluations', errMsg(e), 'error');
      }
    })();
  }, [addToast, canFill, canReview, isAdmin, loadCycle, loadForm, loadInbox]);

  const onChangeCycle = async (nextCycle: string) => {
    if (!nextCycle || nextCycle === cycleKey) return;
    setBusy(true);
    try {
      const c = await loadCycle(nextCycle);
      setOpenDoc(null);
      if (canReview) {
        await loadInbox(c.cycle_key);
        try {
          const existing = await evaluationService.getReport(c.cycle_key);
          setReport(existing.report || existing);
        } catch {
          setReport(null);
        }
      }
      if (canFill && (tab === 'form' || tab === 'team')) {
        const formType = tab === 'team' ? 'team' : 'self';
        const doc = await evaluationService.getMine(formType, c.cycle_key);
        setAnswers(doc.answers || {});
        setStatus(doc.status || 'draft');
        setDirty(false);
        if (doc.uploaded_pdf_path) {
          setUploadedPdf({ path: doc.uploaded_pdf_path, name: doc.uploaded_pdf_name || 'evaluation.pdf' });
        } else {
          setUploadedPdf(null);
          setShowMyPdfPreview(false);
        }
      }
    } catch (e) {
      addToast('Cycle switch failed', errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleFormChange = (next: Record<string, any>) => {
    setAnswers(next);
    setDirty(true);
    setAutosaveState('idle');
  };

  useEffect(() => {
    if (!dirty || !windowOpen || busy || formLoading) return;
    if (tab !== 'form' && tab !== 'team') return;
    const formType = tab === 'team' ? 'team' : 'self';
    const timer = window.setTimeout(() => {
      setAutosaveState('saving');
      void evaluationService
        .saveDraft(formType, answersRef.current, cycleKey)
        .then((doc) => {
          setStatus(doc.status);
          setDirty(false);
          setAutosaveState('saved');
          setLastSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        })
        .catch(() => {
          setAutosaveState('idle');
        });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [answers, busy, cycleKey, dirty, formLoading, tab, windowOpen]);

  const onClearForm = () => {
    if (!window.confirm('Clear all editable fields in this form? Auto-filled employee details will be kept.')) {
      return;
    }
    const formType = tab === 'team' ? 'team' : 'self';
    const cur = answersRef.current || {};
    if (formType === 'self') {
      handleFormChange({
        full_name: cur.full_name || '',
        employee_id: cur.employee_id || '',
        designation: cur.designation || '',
        department: cur.department || '',
        reporting_manager: cur.reporting_manager || '',
        date_of_joining: cur.date_of_joining || '',
        period_from: cur.period_from || '',
        period_to: cur.period_to || '',
        date_of_submission: cur.date_of_submission || '',
        work_location: 'Onsite',
        review_type: 'Monthly',
        responsibilities: ['', '', '', ''],
        goals: [
          { goal: '', target: '', achieved: '', status: '' },
          { goal: '', target: '', achieved: '', status: '' },
          { goal: '', target: '', achieved: '', status: '' },
        ],
        top_achievements: ['', '', ''],
        competency_ratings: {},
        competency_comments: {},
        overall_self_rating: null,
        challenges: '',
        strengths: '',
        areas_to_improve: '',
        training_acquired: [
          { name: '', date: '', how_helped: '' },
          { name: '', date: '', how_helped: '' },
        ],
        training_wanted: '',
        next_goals: [
          { goal: '', measure: '', target_date: '' },
          { goal: '', measure: '', target_date: '' },
          { goal: '', measure: '', target_date: '' },
        ],
        company_feedback: '',
        signoff_name: cur.full_name || '',
        signoff_signature: '',
        signoff_date: '',
        manager_signoff_name: cur.manager_signoff_name || '',
        manager_signoff_date: cur.manager_signoff_date || '',
        hr_signoff_name: cur.hr_signoff_name || '',
        hr_signoff_date: cur.hr_signoff_date || '',
        manager_comments: cur.manager_comments || '',
        hr_received_on: cur.hr_received_on || '',
        hr_filed_by: cur.hr_filed_by || '',
      });
    } else {
      handleFormChange({
        ...cur,
        evaluation_ref: cur.evaluation_ref || '',
        date_of_evaluation: '',
        date_of_review_meeting: '',
        review_type: 'Monthly',
        members: (cur.members || []).map((m: any) => ({
          user_id: m.user_id || '',
          full_name: m.full_name || '',
          employee_id: m.employee_id || '',
          job_title: m.job_title || '',
          department: m.department || '',
          date_of_joining: m.date_of_joining || '',
          employment_status: m.employment_status || 'Confirmed',
          work_mode: m.work_mode || 'Onsite',
          ratings: {},
          comments: {},
          final_score: null,
          attendance: { working_days: '', days_present: '', leave_taken: '', late_arrivals: '', unapproved_absences: '', warnings_issued: '' },
          achievements: ['', '', ''],
          strengths: ['', '', ''],
          improvements: [{ area: '', action: '' }, { area: '', action: '' }, { area: '', action: '' }],
          overall_rating: '',
        })),
        previous_goals: [
          { goal: '', target_date: '', status: '', remarks: '' },
          { goal: '', target_date: '', status: '', remarks: '' },
          { goal: '', target_date: '', status: '', remarks: '' },
        ],
        previous_goals_na: false,
        next_goals: [
          { goal: '', measure: '', target_date: '' },
          { goal: '', measure: '', target_date: '' },
          { goal: '', measure: '', target_date: '' },
          { goal: '', measure: '', target_date: '' },
        ],
        training_plan: [
          { need: '', method: '', timeline: '' },
          { need: '', method: '', timeline: '' },
        ],
        final_weighted_score: null,
        overall_rating: '',
        supervisor_recommendation: '',
        supervisor_recommendation_other: '',
        supervisor_comments: '',
      });
    }
    setShowValidation(false);
    addToast('Form cleared', 'All editable fields have been reset.', 'success');
  };

  const onSyncAttendance = () => {
    const teamAtt = prefillContext?.team_attendance || {};
    const members: any[] = answers.members || [];
    if (members.length === 0) return;
    const nextMembers = members.map((m) => {
      const snap = teamAtt[m.user_id];
      if (!snap) return m;
      return {
        ...m,
        attendance: {
          ...(m.attendance || {}),
          working_days: String(snap.working_days ?? m.attendance?.working_days ?? ''),
          days_present: String(snap.days_present ?? m.attendance?.days_present ?? ''),
          leave_taken: String(snap.leave_taken ?? m.attendance?.leave_taken ?? ''),
          late_arrivals: String(snap.late_arrivals ?? m.attendance?.late_arrivals ?? ''),
        },
      };
    });
    handleFormChange({ ...answers, members: nextMembers });
    addToast('Attendance synced', 'Updated working days, presence, leaves, and late arrivals from records.', 'success');
  };

  const onAutofillSelf = async () => {
    setAutofilling(true);
    try {
      const res = await evaluationService.autofillMine(cycleKey);
      const next = { ...answersRef.current };

      const existingResp: string[] = Array.isArray(next.responsibilities) ? [...next.responsibilities] : ['', '', '', ''];
      const newResp: string[] = res.responsibilities || [];
      let rPtr = 0;
      for (let i = 0; i < existingResp.length && rPtr < newResp.length; i += 1) {
        if (!String(existingResp[i] || '').trim()) {
          existingResp[i] = newResp[rPtr++];
        }
      }
      while (rPtr < newResp.length) {
        existingResp.push(newResp[rPtr++]);
      }
      next.responsibilities = existingResp;

      const existingGoals: any[] = Array.isArray(next.goals) ? [...next.goals] : [{ goal: '', target: '', achieved: '', status: '' }];
      const newGoals: any[] = res.goals || [];
      let gPtr = 0;
      for (let i = 0; i < existingGoals.length && gPtr < newGoals.length; i += 1) {
        const g = existingGoals[i] || {};
        if (!String(g.goal || '').trim() && !String(g.achieved || '').trim()) {
          existingGoals[i] = newGoals[gPtr++];
        }
      }
      while (gPtr < newGoals.length) {
        existingGoals.push(newGoals[gPtr++]);
      }
      next.goals = existingGoals;

      const existingTops: string[] = Array.isArray(next.top_achievements) ? [...next.top_achievements] : ['', '', ''];
      const newTops: string[] = res.top_achievements || [];
      let tPtr = 0;
      for (let i = 0; i < existingTops.length && tPtr < newTops.length; i += 1) {
        if (!String(existingTops[i] || '').trim()) {
          existingTops[i] = newTops[tPtr++];
        }
      }
      next.top_achievements = existingTops;

      handleFormChange(next);
      addToast(
        'Auto-filled empty fields',
        `Extracted from ${res.logs_used || 0} daily logs & ${res.tasks_used || 0} tasks (${res.source === 'ai' ? 'AI summary' : 'records'}).`,
        'success',
      );
    } catch (e) {
      addToast('Auto-fill failed', errMsg(e), 'error');
    } finally {
      setAutofilling(false);
    }
  };

  const onSave = async (submit: boolean) => {
    const formType = tab === 'team' ? 'team' : 'self';
    if (submit) {
      const validationError = countMissingRatings(formType, answers);
      if (validationError) {
        setShowValidation(true);
        addToast('Incomplete form', validationError, 'error');
        return;
      }
    }
    setBusy(true);
    try {
      const fn = submit ? evaluationService.submit : evaluationService.saveDraft;
      const prevStatus = status;
      const doc = await fn(formType, answers, cycleKey);
      setAnswers(doc.answers || answers);
      setStatus(doc.status);
      setDirty(false);
      setShowValidation(false);
      addToast(
        submit ? 'Submitted' : 'Saved',
        submit ? 'Your evaluation is in.' : prevStatus === 'submitted' ? 'Changes saved.' : 'Draft saved.',
        'success',
      );
      await loadCycle();
    } catch (e) {
      addToast('Could not save', errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!uploadedPdf?.path || (tab !== 'form' && tab !== 'team')) {
      setMyPdfPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }
    let cancelled = false;
    const formType = tab === 'team' ? 'team' : 'self';
    void evaluationService
      .getMyUploadedPdfBlob(formType, cycleKey)
      .then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        setMyPdfPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setMyPdfPreviewUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return null;
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cycleKey, tab, uploadedPdf?.path]);

  useEffect(() => {
    if (!openDoc?.id || !openDoc?.uploaded_pdf_path) {
      setInboxPdfPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }
    let cancelled = false;
    void evaluationService
      .getSubmissionUploadedPdfBlob(openDoc.id)
      .then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        setInboxPdfPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setInboxPdfPreviewUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return null;
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [openDoc?.id, openDoc?.uploaded_pdf_path]);

  const onImportPdf = async (file: File) => {
    const formType = tab === 'team' ? 'team' : 'self';
    setBusy(true);
    try {
      const doc = await evaluationService.importPdf(formType, file, cycleKey);
      setAnswers(doc.answers || {});
      setStatus(doc.status || 'draft');
      setDirty(false);
      setShowValidation(false);
      if (doc.uploaded_pdf_path) {
        setUploadedPdf({ path: doc.uploaded_pdf_path, name: doc.uploaded_pdf_name || file.name });
        setShowMyPdfPreview(true);
      }
      addToast('PDF imported', 'Fields were extracted into your form. Review the preview and submit when ready.', 'success');
    } catch (e) {
      addToast('PDF import failed', errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const onRemovePdf = async () => {
    const formType = tab === 'team' ? 'team' : 'self';
    setBusy(true);
    try {
      await evaluationService.removeUploadedPdf(formType, cycleKey);
      setUploadedPdf(null);
      setShowMyPdfPreview(false);
      addToast('PDF removed', 'Uploaded PDF detached from your draft.', 'success');
    } catch (e) {
      addToast('Could not remove PDF', errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openInbox = async () => {
    setBusy(true);
    try {
      await loadInbox(cycleKey);
      setTab('inbox');
      setOpenDoc(null);
    } catch (e) {
      addToast('Inbox', errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openSubmission = async (id: string) => {
    setBusy(true);
    try {
      setOpenDoc(await evaluationService.getSubmission(id));
      setComment('');
      setReviewScore('');
    } catch (e) {
      addToast('Submission', errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const onGenerate = async () => {
    if (!cycleKey) return;
    setGenerating(true);
    try {
      const result = await evaluationService.generate(cycleKey);
      setReport(result.report);
      setTab('summary');
      await evaluationService.downloadSummary(cycleKey);
      addToast('Summary generated', `${result.report?.employee_count || 0} employees. PDF downloaded.`, 'success');
    } catch (e) {
      addToast('Could not generate summary', errMsg(e), 'error');
    } finally {
      setGenerating(false);
    }
  };

  const headerDesc = useMemo(() => {
    if (!cycle) return 'Monthly self-evaluation';
    const open = cycle.is_open ? 'Open for filling' : 'Closed';
    return `${cycle.cycle_key} · ${open} · due ${cycle.due_on}`;
  }, [cycle]);

  const tabs = [
    canFill ? { id: 'form' as const, label: 'My form' } : null,
    isLead ? { id: 'team' as const, label: 'Team form' } : null,
    canReview ? { id: 'inbox' as const, label: 'Inbox' } : null,
    canReview ? { id: 'summary' as const, label: 'Summary' } : null,
    isAdmin ? { id: 'settings' as const, label: 'Settings' } : null,
  ].filter(Boolean) as { id: typeof tab; label: string }[];

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-canvas">
      <div className="shrink-0 px-4 sm:px-6 pt-5 pb-3 border-b border-border bg-surface">
        <PageHeader
          title="Evaluations"
          description={headerDesc}
          className="mb-3"
          actions={
            canReview ? (
              <div className="flex flex-wrap items-center gap-2">
                {availableCycles.length > 0 && (
                  <select
                    aria-label="Select evaluation cycle"
                    value={cycleKey || ''}
                    disabled={busy || generating}
                    onChange={(e) => void onChangeCycle(e.target.value)}
                    className="h-8 rounded-md border border-border-strong bg-surface px-2.5 text-xs font-medium text-fg focus:outline-none focus:ring-2 focus:ring-accent/30"
                  >
                    {availableCycles.map((ck) => (
                      <option key={ck} value={ck}>
                        {ck}
                      </option>
                    ))}
                  </select>
                )}
                <Button size="sm" loading={generating} loadingText="Generating…" onClick={() => void onGenerate()}>
                  Generate summary
                </Button>
              </div>
            ) : null
          }
        />
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-subtle border border-border">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                if (t.id === tab) return;
                if (t.id === 'inbox') void openInbox();
                else if (t.id === 'form') {
                  setTab('form');
                  void loadForm('self');
                } else if (t.id === 'team') {
                  setTab('team');
                  void loadForm('team');
                } else if (t.id === 'settings') {
                  setTab('settings');
                  void loadSettings().catch((e) => addToast('Settings', errMsg(e), 'error'));
                } else {
                  setTab('summary');
                }
              }}
              className={cn(
                'h-8 px-3.5 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                tab === t.id
                  ? 'bg-accent text-accent-fg shadow-xs'
                  : 'text-fg-2 hover:text-fg hover:bg-hover',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        <div className="max-w-5xl mx-auto w-full px-4 sm:px-6 py-6 space-y-4">
          {(tab === 'form' || tab === 'team') && canFill && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill variant={status === 'submitted' ? 'success' : 'warning'} label={status === 'submitted' ? 'Submitted' : 'Draft'} />
                  {autosaveState === 'saving' ? (
                    <StatusPill variant="neutral" label="Saving…" />
                  ) : dirty ? (
                    <StatusPill variant="accent" label="Unsaved changes" />
                  ) : lastSavedAt ? (
                    <span className="text-xs text-fg-muted">Saved at {lastSavedAt}</span>
                  ) : null}
                  {!windowOpen && <span className="text-xs text-fg-muted">The fill window is closed. You can still read and export this form.</span>}
                  {status === 'submitted' && windowOpen && <span className="text-xs text-fg-muted">Submitted. You can still edit and update before the window closes.</span>}
                </div>
              </div>

              {formLoading ? (
                <div className="bg-surface border border-border rounded-xl p-10 text-center text-sm text-fg-muted">
                  Loading evaluation form…
                </div>
              ) : tab === 'team' ? (
                <TeamEvaluationForm
                  answers={answers}
                  locked={locked}
                  showValidation={showValidation}
                  onSyncAttendance={onSyncAttendance}
                  onChange={handleFormChange}
                />
              ) : (
                <SelfEvaluationForm
                  answers={answers}
                  locked={locked}
                  showValidation={showValidation}
                  prefillContext={prefillContext}
                  autofilling={autofilling}
                  onAutofill={() => void onAutofillSelf()}
                  onChange={handleFormChange}
                />
              )}

              <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-surface/95 backdrop-blur-sm px-4 py-3 rounded-xl border border-border shadow-md">
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={busy || locked || formLoading} onClick={() => void onSave(false)}>
                    {status === 'submitted' ? 'Save changes' : 'Save draft'}
                  </Button>
                  <Button variant="success" disabled={busy || locked || formLoading} onClick={() => void onSave(true)}>
                    {status === 'submitted' ? 'Update submission' : 'Submit evaluation'}
                  </Button>
                  <Button
                    variant="destructive-outline"
                    icon={RotateCcw}
                    disabled={busy || locked || formLoading}
                    onClick={onClearForm}
                  >
                    Clear
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    className={cn(
                      'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-border-strong text-xs font-medium bg-surface text-fg hover:bg-hover transition-colors cursor-pointer select-none',
                      (locked || busy || formLoading) && 'opacity-50 pointer-events-none',
                    )}
                  >
                    <Upload className="h-3.5 w-3.5 text-fg-muted" />
                    Import PDF
                    <input
                      type="file"
                      accept=".pdf,application/pdf"
                      className="hidden"
                      disabled={locked || busy || formLoading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void onImportPdf(f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  <Button
                    variant="outline"
                    size="sm"
                    icon={Download}
                    disabled={busy || formLoading}
                    onClick={() => void evaluationService.downloadMine(tab === 'team' ? 'team' : 'self', cycleKey)}
                  >
                    Download PDF
                  </Button>
                </div>
              </div>

              {uploadedPdf && (
                <div className="bg-surface border border-border rounded-xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-4 w-4 text-accent shrink-0" />
                      <span className="text-sm font-medium text-fg truncate">{uploadedPdf.name}</span>
                      <StatusPill variant="info" dot>Imported PDF</StatusPill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        icon={showMyPdfPreview ? EyeOff : Eye}
                        onClick={() => setShowMyPdfPreview((v) => !v)}
                      >
                        {showMyPdfPreview ? 'Hide preview' : 'Preview PDF'}
                      </Button>
                      {!locked && (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={Trash2}
                          disabled={busy}
                          onClick={() => void onRemovePdf()}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>
                  {showMyPdfPreview && myPdfPreviewUrl && (
                    <iframe
                      src={myPdfPreviewUrl}
                      title="Imported evaluation PDF preview"
                      className="w-full h-[520px] rounded-lg border border-border bg-white"
                    />
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'inbox' && canReview && (
            <div className="space-y-4">
              {openDoc ? (
                <div className="space-y-4">
                  <div className="bg-surface border border-border rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => setOpenDoc(null)}>
                        Back to inbox
                      </Button>
                      <div className="h-4 w-px bg-border" />
                      <div>
                        <h3 className="text-sm font-semibold text-fg">
                          {openDoc.full_name} · {openDoc.form_type === 'team' ? 'Team evaluation' : 'Self-evaluation'}
                        </h3>
                      </div>
                    </div>
                    <Button size="sm" variant="outline" icon={Download} onClick={() => void evaluationService.downloadSubmission(openDoc.id)}>
                      Export PDF
                    </Button>
                  </div>

                  {openDoc.uploaded_pdf_path && (
                    <div className="bg-surface border border-border rounded-xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="h-4 w-4 text-accent shrink-0" />
                          <span className="text-sm font-semibold text-fg truncate">
                            Submitted PDF: {openDoc.uploaded_pdf_name || 'evaluation.pdf'}
                          </span>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          icon={Download}
                          onClick={() => void evaluationService.downloadSubmissionUploadedPdf(openDoc.id, openDoc.uploaded_pdf_name)}
                        >
                          Download uploaded PDF
                        </Button>
                      </div>
                      {inboxPdfPreviewUrl && (
                        <iframe
                          src={inboxPdfPreviewUrl}
                          title="Submitted evaluation PDF"
                          className="w-full h-[520px] rounded-lg border border-border bg-white"
                        />
                      )}
                    </div>
                  )}

                  {openDoc.form_type === 'team' ? (
                    <TeamEvaluationForm answers={openDoc.answers || {}} locked onChange={() => undefined} />
                  ) : (
                    <SelfEvaluationForm answers={openDoc.answers || {}} locked onChange={() => undefined} />
                  )}

                  <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                    <h4 className="text-sm font-semibold text-fg">HR / admin / operations comments</h4>
                    {(openDoc.comments || []).length === 0 && <p className="text-sm text-fg-muted">No comments yet.</p>}
                    {(openDoc.comments || []).map((c: any) => (
                      <div key={c.id} className="rounded-lg bg-subtle px-3.5 py-2.5 border border-border">
                        <p className="text-xs text-fg-muted">
                          <span className="font-medium text-fg-2">{c.author_name}</span> ({c.author_role})
                          {c.review_score != null ? ` · score ${c.review_score}/5` : ''}
                        </p>
                        <p className="text-sm text-fg mt-1">{c.body}</p>
                      </div>
                    ))}
                    <textarea
                      className="w-full min-h-[84px] px-3 py-2 rounded-md border border-border-strong bg-canvas text-sm text-fg placeholder:text-fg-faint focus:outline-none focus:border-ring-border focus:ring-2 focus:ring-ring"
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      placeholder="Add a review comment…"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        max={5}
                        step={0.1}
                        className="h-9 w-28 px-3 rounded-md border border-border-strong bg-canvas text-sm text-fg focus:outline-none focus:border-ring-border focus:ring-2 focus:ring-ring"
                        placeholder="Score (1–5)"
                        value={reviewScore}
                        onChange={(e) => setReviewScore(e.target.value)}
                      />
                      <Button
                        disabled={busy || !comment.trim()}
                        onClick={() =>
                          void evaluationService
                            .addComment(openDoc.id, comment, reviewScore ? Number(reviewScore) : undefined)
                            .then(() => openSubmission(openDoc.id))
                            .catch((e) => addToast('Comment', errMsg(e), 'error'))
                        }
                      >
                        Add comment
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-surface border border-border rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-fg">Review inbox</h2>
                      <p className="text-xs text-fg-muted mt-0.5">
                        {(inboxData?.people || []).length} people · {(inboxData?.missing || []).length} still missing
                      </p>
                    </div>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void openInbox()}>
                      Refresh
                    </Button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left bg-subtle text-[11px] uppercase tracking-wide text-fg-muted">
                          <th className="px-5 py-2.5 font-semibold">Employee</th>
                          <th className="px-3 py-2.5 font-semibold">Role</th>
                          <th className="px-3 py-2.5 font-semibold">Self form</th>
                          <th className="px-3 py-2.5 font-semibold">Team form</th>
                          <th className="px-5 py-2.5 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(inboxData?.people || []).map((row: any) => (
                          <tr key={row.user.id} className="border-t border-border hover:bg-subtle/40 transition-colors">
                            <td className="px-5 py-3">
                              <div className="font-medium text-fg">{row.user.full_name}</div>
                              <div className="text-xs text-fg-muted">{row.user.email}</div>
                            </td>
                            <td className="px-3 py-3 text-fg-2">{row.user.designation || row.user.role}</td>
                            <td className="px-3 py-3">
                              <StatusPill variant={statusVariant(row.self?.status)} label={row.self?.status || 'missing'} />
                            </td>
                            <td className="px-3 py-3">
                              {row.team?.id ? (
                                <StatusPill variant={statusVariant(row.team?.status)} label={row.team?.status} />
                              ) : row.team_form_optional ? (
                                <StatusPill variant="neutral" label="optional (0 members)" />
                              ) : (row.is_team_lead ?? row.user.role === 'team_lead') ? (
                                <StatusPill variant={statusVariant(row.team?.status)} label="missing" />
                              ) : (
                                <span className="text-fg-muted">—</span>
                              )}
                            </td>
                            <td className="px-5 py-3">
                              <div className="flex flex-wrap justify-end gap-2">
                                {row.self?.id && (
                                  <Button size="sm" variant="outline" onClick={() => void openSubmission(row.self.id)}>
                                    View form
                                  </Button>
                                )}
                                {row.team?.id && (
                                  <Button size="sm" variant="outline" onClick={() => void openSubmission(row.team.id)}>
                                    View team form
                                  </Button>
                                )}
                                {row.self?.id && (
                                  <Button size="sm" variant="ghost" onClick={() => void evaluationService.downloadSubmission(row.self.id)}>
                                    Export PDF
                                  </Button>
                                )}
                                {!row.complete && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                      void evaluationService
                                        .remind(row.user.id, cycleKey)
                                        .then(() => addToast('Reminder', 'Reminder sent if email is configured.', 'success'))
                                        .catch((e) => addToast('Reminder', errMsg(e), 'error'))
                                    }
                                  >
                                    Remind
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'settings' && isAdmin && (
            <EvaluationSettingsPanel
              settings={settingsData}
              loading={settingsLoading}
              saving={settingsSaving}
              onSave={handleSaveSettings}
              onRefresh={async () => {
                try {
                  await loadSettings();
                } catch (e) {
                  addToast('Settings', errMsg(e), 'error');
                }
              }}
            />
          )}

          {tab === 'summary' && canReview && (
            <div className="space-y-4">
              {!report ? (
                <div className="bg-surface border border-border rounded-xl p-8 text-center">
                  <p className="text-sm text-fg-muted">No summary for this cycle yet.</p>
                  <Button className="mt-4" loading={generating} onClick={() => void onGenerate()}>
                    Generate summary
                  </Button>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-lg font-semibold text-fg">Employee Self-Evaluation Summary</h2>
                      <p className="text-sm text-fg-muted">
                        {report.period_label} · {report.employee_count} employees · Prepared by {report.prepared_by} · {report.prepared_on}
                      </p>
                    </div>
                    <Button variant="outline" icon={Download} onClick={() => cycleKey && void evaluationService.downloadSummary(cycleKey)}>
                      Download PDF
                    </Button>
                  </div>
                  <div className="bg-surface border border-border rounded-xl overflow-hidden">
                    <div className="px-5 py-3 border-b border-border text-sm font-semibold text-fg">At a glance</div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-subtle text-left text-[11px] uppercase tracking-wide text-fg-muted">
                            <th className="px-4 py-2.5">Employee</th>
                            <th className="px-3 py-2.5">Role</th>
                            <th className="px-3 py-2.5">Days present</th>
                            <th className="px-3 py-2.5">Late</th>
                            <th className="px-3 py-2.5">Avg rating</th>
                            <th className="px-4 py-2.5">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(report.glance || []).map((row: any) => (
                            <tr key={row.user_id} className="border-t border-border">
                              <td className="px-4 py-2.5 font-medium text-fg">{row.name}</td>
                              <td className="px-3 py-2.5 text-fg-2">{row.role}</td>
                              <td className="px-3 py-2.5 text-fg">{row.days_present ?? '—'}{row.working_days ? ` / ${row.working_days}` : ''}</td>
                              <td className="px-3 py-2.5 text-fg">{row.late_arrivals ?? '—'}</td>
                              <td className="px-3 py-2.5 text-fg">{row.avg_rating ?? '—'}{row.rating_starred ? '*' : ''}</td>
                              <td className="px-4 py-2.5"><StatusPill variant={statusVariant(row.status)} label={row.status} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="px-5 py-3 text-xs text-fg-muted border-t border-border">
                      Avg rating blends self-ratings with HR/admin review scores. * means the figure is not the raw self average.
                    </p>
                  </div>
                  <div className="bg-surface border border-border rounded-xl p-5">
                    <h3 className="text-sm font-semibold text-fg mb-2">Company-wide themes</h3>
                    <ul className="list-disc pl-5 space-y-1 text-sm text-fg-2">
                      {(report.themes || []).map((t: string) => <li key={t}>{t}</li>)}
                    </ul>
                  </div>
                  {(report.employees || []).map((emp: any) => (
                    <div key={emp.user_id} className="bg-surface border border-border rounded-xl p-5 space-y-4">
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-border">
                        <div>
                          <h3 className="font-semibold text-fg">{emp.name}</h3>
                          <p className="text-xs text-fg-muted">{emp.role}</p>
                        </div>
                        <StatusPill variant={statusVariant(emp.status)} label={emp.status} />
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {[
                          ['Targets achieved', emp.targets_achieved],
                          ['Missed targets', emp.missed_targets],
                          ['Next month goals', emp.next_goals],
                          ['Area of improvement', emp.improvement],
                          ['Exceptions', emp.exceptions],
                          ['Red flags', emp.red_flags],
                          ['How to improve', emp.how_to_improve],
                        ].map(([label, value]) => (
                          <div key={String(label)} className="rounded-lg bg-subtle/40 p-3 border border-border">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{label}</p>
                            <p className="text-sm text-fg mt-1">{value || '—'}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

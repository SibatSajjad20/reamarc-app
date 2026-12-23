import { useEffect, useState } from 'react';
import { ArrowRight, ClipboardCheck, Download } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { evaluationService } from '@/services/evaluationService';
import { isCompanyModuleEnabled } from '@/utils/companyModules';
import { Button } from '../ui/button';
import { StatusPill } from '../ui/StatusPill';
import type { ViewType } from '@/types';

interface Props {
  onNavigateView: (view: ViewType, subSection?: string) => void;
}

export function EvaluationDashboardCard({ onNavigateView }: Props) {
  const { user } = useAuth();
  const isClient = (user?.role || '').toLowerCase() === 'client';
  const enabled = Boolean(user && !isClient && isCompanyModuleEnabled(user, 'evaluations'));

  const [cycle, setCycle] = useState<any>(null);
  const [cycles, setCycles] = useState<string[]>([]);
  const [selectedCycle, setSelectedCycle] = useState<string>('');
  const [inboxStats, setInboxStats] = useState<{ total: number; complete: number } | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void evaluationService
      .getCycle()
      .then(async (c) => {
        if (cancelled) return;
        setCycle(c);
        setSelectedCycle(c.cycle_key);
        if (c.can_review) {
          try {
            const res = await evaluationService.listCycles();
            if (!cancelled && Array.isArray(res?.cycles)) {
              setCycles(res.cycles);
            }
          } catch {
            if (!cancelled) setCycles([c.cycle_key]);
          }
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !cycle?.can_review || !selectedCycle) return;
    let cancelled = false;
    void evaluationService
      .inbox(selectedCycle)
      .then((data) => {
        if (cancelled) return;
        const people = Array.isArray(data?.people) ? data.people : [];
        const complete = people.filter((p: any) => p.complete).length;
        setInboxStats({ total: people.length, complete });
      })
      .catch(() => {
        if (!cancelled) setInboxStats(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, cycle?.can_review, selectedCycle]);

  if (!enabled || !cycle) return null;

  const isReviewer = Boolean(cycle.can_review);
  // Employees & team leads only see this card during the last-week open window.
  if (!isReviewer && !cycle.is_open) return null;

  const openEvaluations = (targetCycle?: string) => {
    if (targetCycle) {
      try {
        sessionStorage.setItem('eval_selected_cycle', targetCycle);
      } catch {
        /* ignore */
      }
    }
    onNavigateView('evaluations');
  };

  if (isReviewer) {
    const cycleList = cycles.length > 0 ? cycles : [cycle.cycle_key];
    return (
      <div className="mb-4 bg-surface border border-border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-accent/10 text-accent flex items-center justify-center shrink-0">
            <ClipboardCheck className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-fg">Monthly Evaluations</span>
              <StatusPill variant={cycle.is_open && selectedCycle === cycle.cycle_key ? 'success' : 'neutral'} dot>
                {selectedCycle === cycle.cycle_key ? (cycle.is_open ? 'Window open' : 'Window closed') : 'Archive'}
              </StatusPill>
              {inboxStats && (
                <span className="text-xs text-fg-muted">
                  {inboxStats.complete}/{inboxStats.total} completed
                </span>
              )}
            </div>
            <p className="text-xs text-fg-muted mt-0.5">
              Review submissions, add HR comments, or inspect previous months&apos; reports.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Evaluation month"
            value={selectedCycle}
            onChange={(e) => setSelectedCycle(e.target.value)}
            className="h-8 rounded-md border border-border-strong bg-surface px-2.5 text-xs font-medium text-fg focus:outline-none focus:ring-2 focus:ring-accent/30"
          >
            {cycleList.map((ck) => (
              <option key={ck} value={ck}>
                {ck}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            icon={Download}
            loading={downloading}
            onClick={() => {
              if (!selectedCycle) return;
              setDownloading(true);
              void evaluationService.downloadSummary(selectedCycle).finally(() => setDownloading(false));
            }}
          >
            Summary PDF
          </Button>
          <Button size="sm" variant="primary" icon={ArrowRight} onClick={() => openEvaluations(selectedCycle)}>
            Open evaluations
          </Button>
        </div>
      </div>
    );
  }

  const outstanding: string[] = Array.isArray(cycle.outstanding) ? cycle.outstanding : [];
  const allSubmitted = outstanding.length === 0;

  return (
    <div className="mb-4 bg-surface border border-border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <div className="h-9 w-9 rounded-lg bg-accent/10 text-accent flex items-center justify-center shrink-0">
          <ClipboardCheck className="h-4.5 w-4.5" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-fg">Monthly Evaluation ({cycle.cycle_key})</span>
            <StatusPill variant={allSubmitted ? 'success' : 'warning'} dot>
              {allSubmitted ? 'Submitted' : `${outstanding.length} pending`}
            </StatusPill>
          </div>
          <p className="text-xs text-fg-muted mt-0.5">
            {allSubmitted
              ? `Submitted for ${cycle.cycle_key}. You can still review or update before ${cycle.due_on}.`
              : `Open for the last week of the month — please submit before ${cycle.due_on}.`}
          </p>
        </div>
      </div>

      <Button size="sm" variant={allSubmitted ? 'outline' : 'primary'} icon={ArrowRight} onClick={() => openEvaluations(cycle.cycle_key)}>
        {allSubmitted ? 'View evaluation' : 'Fill evaluation'}
      </Button>
    </div>
  );
}

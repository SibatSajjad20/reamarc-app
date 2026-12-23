import { Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusPill } from '@/components/ui/StatusPill';
import {
  computeAverageRating,
  GOAL_STATUSES,
  normalizeGoalStatus,
  REVIEW_TYPES,
  SELF_KEYS,
  WORK_LOCATIONS,
} from './constants';
import {
  AddRowButton,
  AutoTextInput,
  ChoiceRow,
  DateInput,
  Field,
  FormBanner,
  Paper,
  RatingPills,
  RemoveRowButton,
  Section,
  SectionNav,
  SelectInput,
  TextArea,
  TextInput,
} from './formBits';

type Answers = Record<string, any>;

const SELF_SECTIONS = [
  { id: 'self-sec-1', label: '1. Details' },
  { id: 'self-sec-2', label: '2. Responsibilities' },
  { id: 'self-sec-3', label: '3. Goals' },
  { id: 'self-sec-4', label: '4. Ratings' },
  { id: 'self-sec-5', label: '5. Challenges' },
  { id: 'self-sec-6', label: '6. Strengths' },
  { id: 'self-sec-7', label: '7. Learning' },
  { id: 'self-sec-8', label: '8. Next Goals' },
  { id: 'self-sec-9', label: '9. Feedback' },
];

export function SelfEvaluationForm({
  answers,
  locked,
  showValidation = false,
  prefillContext,
  autofilling = false,
  onAutofill,
  onChange,
}: {
  answers: Answers;
  locked: boolean;
  showValidation?: boolean;
  prefillContext?: Record<string, any> | null;
  autofilling?: boolean;
  onAutofill?: () => void;
  onChange: (next: Answers) => void;
}) {
  const set = (key: string, value: unknown) => onChange({ ...answers, [key]: value });
  const ratings = answers.competency_ratings || {};
  const comments = answers.competency_comments || {};

  const responsibilities: string[] = answers.responsibilities?.length ? answers.responsibilities : ['', '', '', ''];
  const goals: any[] = answers.goals?.length
    ? answers.goals
    : [
        { goal: '', target: '', achieved: '', status: '' },
        { goal: '', target: '', achieved: '', status: '' },
        { goal: '', target: '', achieved: '', status: '' },
      ];
  const tops: string[] = answers.top_achievements?.length ? answers.top_achievements : ['', '', ''];
  const training: any[] = answers.training_acquired?.length
    ? answers.training_acquired
    : [
        { name: '', date: '', how_helped: '' },
        { name: '', date: '', how_helped: '' },
      ];
  const nextGoals: any[] = answers.next_goals?.length
    ? answers.next_goals
    : [
        { goal: '', measure: '', target_date: '' },
        { goal: '', measure: '', target_date: '' },
        { goal: '', measure: '', target_date: '' },
      ];

  const ratedCount = SELF_KEYS.filter((c) => {
    const v = Number(ratings[c.key]);
    return Number.isFinite(v) && v >= 1 && v <= 5;
  }).length;
  const avgSelf = computeAverageRating(ratings, SELF_KEYS);
  const overallValid = Number.isFinite(Number(answers.overall_self_rating)) && Number(answers.overall_self_rating) >= 1;

  return (
    <Paper>
      <FormBanner
        kicker="Reamarc · Employee form"
        title="Employee Self-Evaluation Report"
        subtitle="To be completed before your performance review meeting. Be specific and include concrete examples where possible."
        rightSlot={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              variant={ratedCount === SELF_KEYS.length ? 'success' : 'neutral'}
              label={`${ratedCount}/${SELF_KEYS.length} rated`}
            />
            {avgSelf !== null ? (
              <StatusPill variant="accent" label={`Avg ${avgSelf.toFixed(1)} / 5`} />
            ) : null}
          </div>
        }
      />

      {prefillContext?.attendance?.working_days || (!locked && onAutofill) ? (
        <div className="bg-surface border border-border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-fg-2">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
            {prefillContext?.attendance?.working_days ? (
              <>
                <span className="font-semibold text-fg">Your {prefillContext.cycle_key} activity:</span>
                <span>Present: <strong className="text-fg">{prefillContext.attendance.days_present ?? 0}</strong> / {prefillContext.attendance.working_days} days</span>
                <span>Late: <strong className="text-fg">{prefillContext.attendance.late_arrivals ?? 0}</strong></span>
                <span>Daily logs: <strong className="text-fg">{prefillContext.daily_log_count ?? 0}</strong> ({prefillContext.daily_log_hours ?? 0}h)</span>
                {(prefillContext.tasks || []).length > 0 ? (
                  <span>Assigned tasks: <strong className="text-fg">{prefillContext.tasks.length}</strong></span>
                ) : null}
              </>
            ) : (
              <span className="text-fg-muted">Pull your monthly daily logs and assigned tasks into empty fields.</span>
            )}
          </div>
          {!locked && onAutofill ? (
            <Button
              size="sm"
              variant="soft"
              icon={Sparkles}
              loading={autofilling}
              loadingText="Extracting…"
              onClick={onAutofill}
            >
              Auto-fill from logs & tasks
            </Button>
          ) : null}
        </div>
      ) : null}

      <SectionNav items={SELF_SECTIONS} />

      <Section id="self-sec-1" n="1" title="Employee Details" nextSection={SELF_SECTIONS[1]}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
          <Field label="Full name">
            <AutoTextInput disabled value={answers.full_name || ''} />
          </Field>
          <Field label="Employee ID">
            <TextInput disabled value={answers.employee_id || ''} />
          </Field>
          <Field label="Designation">
            <AutoTextInput disabled value={answers.designation || ''} />
          </Field>
          <Field label="Department / Team">
            <AutoTextInput disabled value={answers.department || ''} />
          </Field>
          <Field label="Reporting manager">
            <AutoTextInput disabled value={answers.reporting_manager || ''} />
          </Field>
          <Field label="Date of joining">
            <DateInput disabled value={answers.date_of_joining || ''} />
          </Field>
          <Field label="Review period from">
            <DateInput disabled value={answers.period_from || ''} />
          </Field>
          <Field label="Review period to">
            <DateInput disabled value={answers.period_to || ''} />
          </Field>
          <Field label="Date of submission">
            <DateInput disabled value={answers.date_of_submission || ''} />
          </Field>
          <Field label="Work location" className="sm:col-span-2 lg:col-span-1">
            <ChoiceRow disabled={locked} value={answers.work_location || ''} options={WORK_LOCATIONS} onChange={(v) => set('work_location', v)} />
          </Field>
          <Field label="Review type" className="sm:col-span-2">
            <ChoiceRow disabled={locked} value={answers.review_type || ''} options={REVIEW_TYPES} onChange={(v) => set('review_type', v)} />
          </Field>
        </div>
      </Section>

      <Section id="self-sec-2" n="2" title="Key Responsibilities" hint="List your main responsibilities during this review period." prevSection={SELF_SECTIONS[0]} nextSection={SELF_SECTIONS[2]}>
        <div className="space-y-2.5">
          {responsibilities.map((r, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="w-6 pt-2 text-xs font-medium text-fg-muted text-right shrink-0">{i + 1}.</span>
              <AutoTextInput
                disabled={locked}
                placeholder={`Responsibility ${i + 1}`}
                value={r || ''}
                onChange={(e) => {
                  const next = [...responsibilities];
                  next[i] = e.target.value;
                  set('responsibilities', next);
                }}
              />
              {!locked && responsibilities.length > 1 ? (
                <RemoveRowButton
                  label={`Remove responsibility ${i + 1}`}
                  onClick={() => set('responsibilities', responsibilities.filter((_, idx) => idx !== i))}
                />
              ) : null}
            </div>
          ))}
        </div>
        {!locked ? (
          <AddRowButton label="Add responsibility" onClick={() => set('responsibilities', [...responsibilities, ''])} />
        ) : null}
      </Section>

      <Section id="self-sec-3" n="3" title="Goals and Achievements" hint="Track your goals for this period and highlight your top achievements." prevSection={SELF_SECTIONS[1]} nextSection={SELF_SECTIONS[3]}>
        <div className="space-y-3">
          {goals.map((g, i) => (
            <div key={i} className="rounded-lg border border-border bg-subtle/30 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-fg-2">Goal #{i + 1}</span>
                {!locked && goals.length > 1 ? (
                  <RemoveRowButton
                    label={`Remove goal ${i + 1}`}
                    onClick={() => set('goals', goals.filter((_, idx) => idx !== i))}
                  />
                ) : null}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                <Field label="Goal / Objective" className="md:col-span-5">
                  <AutoTextInput
                    disabled={locked}
                    placeholder="What did you aim to accomplish?"
                    value={g.goal || ''}
                    onChange={(e) => {
                      const next = [...goals];
                      next[i] = { ...g, goal: e.target.value };
                      set('goals', next);
                    }}
                  />
                </Field>
                <Field label="Target" className="md:col-span-4">
                  <AutoTextInput
                    disabled={locked}
                    placeholder="Metric or milestone"
                    value={g.target || ''}
                    onChange={(e) => {
                      const next = [...goals];
                      next[i] = { ...g, target: e.target.value };
                      set('goals', next);
                    }}
                  />
                </Field>
                <Field label="Status" className="md:col-span-3">
                  <SelectInput
                    disabled={locked}
                    value={normalizeGoalStatus(g.status)}
                    placeholder="Select status"
                    options={GOAL_STATUSES.map((s) => ({ value: s, label: s }))}
                    onChange={(v) => {
                      const next = [...goals];
                      next[i] = { ...g, status: v };
                      set('goals', next);
                    }}
                  />
                </Field>
                <Field label="What I achieved" className="md:col-span-12">
                  <TextArea
                    className="min-h-[64px]"
                    disabled={locked}
                    placeholder="Describe the outcome and supporting evidence"
                    value={g.achieved || ''}
                    onChange={(e) => {
                      const next = [...goals];
                      next[i] = { ...g, achieved: e.target.value };
                      set('goals', next);
                    }}
                  />
                </Field>
              </div>
            </div>
          ))}
        </div>
        {!locked ? (
          <AddRowButton
            label="Add goal"
            onClick={() => set('goals', [...goals, { goal: '', target: '', achieved: '', status: '' }])}
          />
        ) : null}

        <div className="mt-6 pt-5 border-t border-border">
          <p className="text-xs font-semibold text-fg-2 mb-2.5">Top achievements this period</p>
          <div className="space-y-2">
            {tops.map((t, i) => (
              <div key={i} className="flex items-start gap-2">
                <span className="w-6 pt-2 text-xs font-medium text-fg-muted text-right shrink-0">{i + 1}.</span>
                <AutoTextInput
                  disabled={locked}
                  placeholder={`Achievement ${i + 1}`}
                  value={t || ''}
                  onChange={(e) => {
                    const next = [...tops];
                    next[i] = e.target.value;
                    set('top_achievements', next);
                  }}
                />
                {!locked && tops.length > 1 ? (
                  <RemoveRowButton
                    label={`Remove achievement ${i + 1}`}
                    onClick={() => set('top_achievements', tops.filter((_, idx) => idx !== i))}
                  />
                ) : null}
              </div>
            ))}
          </div>
          {!locked ? (
            <AddRowButton label="Add achievement" onClick={() => set('top_achievements', [...tops, ''])} />
          ) : null}
        </div>
      </Section>

      <Section
        id="self-sec-4"
        n="4"
        title="Competency Self-Rating"
        hint="1 = Unsatisfactory · 2 = Needs improvement · 3 = Meets expectations · 4 = Exceeds expectations · 5 = Outstanding"
        prevSection={SELF_SECTIONS[2]}
        nextSection={SELF_SECTIONS[4]}
        badge={
          <span className="text-xs font-medium text-fg-muted">
            {ratedCount}/{SELF_KEYS.length} required
          </span>
        }
      >
        <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
          {SELF_KEYS.map((c) => {
            const val = ratings[c.key];
            const missing = showValidation && (val == null || val === '');
            return (
              <div
                key={c.key}
                className="p-3.5 bg-surface flex flex-col lg:flex-row lg:items-center gap-3"
              >
                <div className="lg:w-[30%] min-w-0">
                  <p className="text-sm font-medium text-fg">
                    {c.label}
                    <span className="text-danger-fg ml-0.5">*</span>
                  </p>
                  {missing ? (
                    <p className="text-xs text-danger-fg mt-0.5">Rating required to submit</p>
                  ) : null}
                </div>
                <div className="lg:w-[28%] shrink-0">
                  <RatingPills
                    disabled={locked}
                    invalid={missing}
                    showSelectedLabel
                    value={val}
                    onChange={(n) => set('competency_ratings', { ...ratings, [c.key]: n })}
                  />
                </div>
                <div className="lg:flex-1 min-w-0">
                  <AutoTextInput
                    disabled={locked}
                    placeholder="Comments or example…"
                    value={comments[c.key] || ''}
                    onChange={(e) => set('competency_comments', { ...comments, [c.key]: e.target.value })}
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-4 p-4 rounded-lg border border-border bg-subtle/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-fg">
              Overall self-rating (1–5) <span className="text-danger-fg">*</span>
            </p>
            {showValidation && !overallValid ? (
              <p className="text-xs text-danger-fg mt-0.5">Overall self-rating is required to submit</p>
            ) : avgSelf !== null ? (
              <p className="text-xs text-fg-muted mt-0.5">Competency average: {avgSelf.toFixed(1)} / 5</p>
            ) : null}
          </div>
          <RatingPills
            disabled={locked}
            invalid={showValidation && !overallValid}
            showSelectedLabel
            value={answers.overall_self_rating}
            onChange={(n) => set('overall_self_rating', n)}
          />
        </div>
      </Section>

      <Section id="self-sec-5" n="5" title="Challenges Faced" hint="What obstacles did you face, how did you handle them, and what support would have helped?" prevSection={SELF_SECTIONS[3]} nextSection={SELF_SECTIONS[5]}>
        <TextArea disabled={locked} value={answers.challenges || ''} onChange={(e) => set('challenges', e.target.value)} />
      </Section>

      <Section id="self-sec-6" n="6" title="Strengths and Areas for Improvement" prevSection={SELF_SECTIONS[4]} nextSection={SELF_SECTIONS[6]}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field label="My key strengths">
            <TextArea disabled={locked} value={answers.strengths || ''} onChange={(e) => set('strengths', e.target.value)} />
          </Field>
          <Field label="Areas where I want to improve">
            <TextArea disabled={locked} value={answers.areas_to_improve || ''} onChange={(e) => set('areas_to_improve', e.target.value)} />
          </Field>
        </div>
      </Section>

      <Section id="self-sec-7" n="7" title="Learning and Development" prevSection={SELF_SECTIONS[5]} nextSection={SELF_SECTIONS[7]}>
        <div className="space-y-3">
          {training.map((t, i) => (
            <div key={i} className="rounded-lg border border-border bg-subtle/30 p-3.5">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs font-semibold text-fg-2">Training #{i + 1}</span>
                {!locked && training.length > 1 ? (
                  <RemoveRowButton
                    label={`Remove training ${i + 1}`}
                    onClick={() => set('training_acquired', training.filter((_, idx) => idx !== i))}
                  />
                ) : null}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                <Field label="Training / skill acquired" className="md:col-span-5">
                  <AutoTextInput
                    disabled={locked}
                    value={t.name || ''}
                    onChange={(e) => {
                      const next = [...training];
                      next[i] = { ...t, name: e.target.value };
                      set('training_acquired', next);
                    }}
                  />
                </Field>
                <Field label="Date" className="md:col-span-3">
                  <DateInput
                    disabled={locked}
                    value={t.date || ''}
                    onChange={(v) => {
                      const next = [...training];
                      next[i] = { ...t, date: v };
                      set('training_acquired', next);
                    }}
                  />
                </Field>
                <Field label="How it helped my work" className="md:col-span-4">
                  <AutoTextInput
                    disabled={locked}
                    value={t.how_helped || ''}
                    onChange={(e) => {
                      const next = [...training];
                      next[i] = { ...t, how_helped: e.target.value };
                      set('training_acquired', next);
                    }}
                  />
                </Field>
              </div>
            </div>
          ))}
        </div>
        {!locked ? (
          <AddRowButton
            label="Add training"
            onClick={() => set('training_acquired', [...training, { name: '', date: '', how_helped: '' }])}
          />
        ) : null}
        <Field label="Training or development I would like next" className="mt-5">
          <TextArea disabled={locked} value={answers.training_wanted || ''} onChange={(e) => set('training_wanted', e.target.value)} />
        </Field>
      </Section>

      <Section id="self-sec-8" n="8" title="Goals for the Next Period" prevSection={SELF_SECTIONS[6]} nextSection={SELF_SECTIONS[8]}>
        <div className="space-y-3">
          {nextGoals.map((g, i) => (
            <div key={i} className="rounded-lg border border-border bg-subtle/30 p-3.5">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs font-semibold text-fg-2">Next goal #{i + 1}</span>
                {!locked && nextGoals.length > 1 ? (
                  <RemoveRowButton
                    label={`Remove next goal ${i + 1}`}
                    onClick={() => set('next_goals', nextGoals.filter((_, idx) => idx !== i))}
                  />
                ) : null}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                <Field label="Goal" className="md:col-span-5">
                  <AutoTextInput
                    disabled={locked}
                    value={g.goal || ''}
                    onChange={(e) => {
                      const next = [...nextGoals];
                      next[i] = { ...g, goal: e.target.value };
                      set('next_goals', next);
                    }}
                  />
                </Field>
                <Field label="How I will measure it" className="md:col-span-4">
                  <AutoTextInput
                    disabled={locked}
                    value={g.measure || ''}
                    onChange={(e) => {
                      const next = [...nextGoals];
                      next[i] = { ...g, measure: e.target.value };
                      set('next_goals', next);
                    }}
                  />
                </Field>
                <Field label="Target date" className="md:col-span-3">
                  <DateInput
                    disabled={locked}
                    value={g.target_date || ''}
                    onChange={(v) => {
                      const next = [...nextGoals];
                      next[i] = { ...g, target_date: v };
                      set('next_goals', next);
                    }}
                  />
                </Field>
              </div>
            </div>
          ))}
        </div>
        {!locked ? (
          <AddRowButton
            label="Add goal"
            onClick={() => set('next_goals', [...nextGoals, { goal: '', measure: '', target_date: '' }])}
          />
        ) : null}
      </Section>

      <Section id="self-sec-9" n="9" title="Feedback for the Company" hint="How can Reamarc improve processes, tools, communication, or the work environment?" prevSection={SELF_SECTIONS[7]}>
        <TextArea disabled={locked} value={answers.company_feedback || ''} onChange={(e) => set('company_feedback', e.target.value)} />
      </Section>
    </Paper>
  );
}

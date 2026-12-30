import { useState } from 'react';
import { ChevronDown, ChevronRight, Users } from 'lucide-react';
import { StatusPill } from '@/components/ui/StatusPill';
import { cn } from '@/lib/utils';
import {
  computeAverageRating,
  EMPLOYMENT_STATUSES,
  OVERALL_RATINGS,
  overallRatingFromScore,
  RATING_SCALE_DETAILS,
  REVIEW_TYPES,
  TEAM_KEYS,
  WORK_LOCATIONS,
} from './constants';
import {
  AddRowButton,
  AutoTextInput,
  ChoiceRow,
  DateInput,
  Field,
  FormBanner,
  GridTable,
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

const RECS = ['No action', 'Confirmation', 'Increment', 'Bonus', 'Promotion', 'Performance Improvement Plan (PIP)', 'Other'];
const PREV_STATUS = ['Achieved', 'Partly achieved', 'Not achieved'];

const TEAM_SECTIONS = [
  { id: 'team-sec-1', label: '1. Details' },
  { id: 'team-sec-2', label: '2. Scale' },
  { id: 'team-sec-3', label: '3. Members' },
  { id: 'team-sec-4', label: '4. Prev Goals' },
  { id: 'team-sec-5', label: '5. Next Goals' },
  { id: 'team-sec-6', label: '6. Training' },
  { id: 'team-sec-7', label: '7. Overall' },
  { id: 'team-sec-8', label: '8. Recommendation' },
];

export function TeamEvaluationForm({
  answers,
  locked,
  showValidation = false,
  onChange,
}: {
  answers: Answers;
  locked: boolean;
  showValidation?: boolean;
  onSyncAttendance?: () => void;
  onChange: (next: Answers) => void;
}) {
  const [activeMemberIdx, setActiveMemberIdx] = useState(0);
  const [scaleOpen, setScaleOpen] = useState(false);

  const set = (key: string, value: unknown) => onChange({ ...answers, [key]: value });
  const members: any[] = answers.members || [];
  const safeMemberIdx = members.length > 0 ? Math.min(activeMemberIdx, members.length - 1) : 0;

  const previous: any[] = answers.previous_goals?.length
    ? answers.previous_goals
    : [
        { goal: '', target_date: '', status: '', remarks: '' },
        { goal: '', target_date: '', status: '', remarks: '' },
        { goal: '', target_date: '', status: '', remarks: '' },
      ];
  const nextGoals: any[] = answers.next_goals?.length
    ? answers.next_goals
    : [
        { goal: '', measure: '', target_date: '' },
        { goal: '', measure: '', target_date: '' },
        { goal: '', measure: '', target_date: '' },
        { goal: '', measure: '', target_date: '' },
      ];
  const training: any[] = answers.training_plan?.length
    ? answers.training_plan
    : [
        { need: '', method: '', timeline: '' },
        { need: '', method: '', timeline: '' },
      ];
  const derivedRef = (() => {
    const p = String(answers.period_from || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(p)) {
      return `RDS/PE/${p.slice(0, 4)}/${p.slice(5, 7)}`;
    }
    return '';
  })();

  const patchMember = (idx: number, patch: Record<string, unknown>) => {
    const next = [...members];
    next[idx] = { ...next[idx], ...patch };
    set('members', next);
  };

  const countMemberRated = (m: any) =>
    TEAM_KEYS.filter((c) => {
      const v = Number(m?.ratings?.[c.key]);
      return Number.isFinite(v) && v >= 1 && v <= 5;
    }).length;

  const totalTeamSlots = members.length * TEAM_KEYS.length;
  const filledTeamSlots = members.reduce((acc, m) => acc + countMemberRated(m), 0);

  const activeMember = members[safeMemberIdx];
  const activeAchievements: string[] = activeMember?.achievements?.length ? activeMember.achievements : ['', '', ''];
  const activeStrengths: string[] = activeMember?.strengths?.length ? activeMember.strengths : ['', '', ''];
  const activeImprovements: any[] = activeMember?.improvements?.length
    ? activeMember.improvements
    : [
        { area: '', action: '' },
        { area: '', action: '' },
        { area: '', action: '' },
      ];

  const memberAvg = activeMember ? computeAverageRating(activeMember.ratings, TEAM_KEYS) : null;

  return (
    <Paper>
      <FormBanner
        kicker="Reamarc Digital Solutions · Human Resources Department"
        title="Team Performance Evaluation Report"
        subtitle={`${answers.form_no || 'RDS/HR/PE-01'} · Version ${answers.version || '1.0'} · ${answers.classification || 'Confidential (HR use only)'}`}
        rightSlot={
          members.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill
                variant={filledTeamSlots === totalTeamSlots ? 'success' : 'neutral'}
                label={`${filledTeamSlots}/${totalTeamSlots} ratings`}
              />
              <StatusPill variant="accent" label={`${members.length} member${members.length === 1 ? '' : 's'}`} />
            </div>
          ) : null
        }
      />

      <SectionNav items={TEAM_SECTIONS} />

      <Section id="team-sec-1" n="1" title="Form & Team Lead Details" nextSection={TEAM_SECTIONS[1]}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
          <Field label="Evaluation Ref. No.">
            <TextInput
              disabled
              value={answers.evaluation_ref || derivedRef}
              placeholder="RDS/PE/YYYY/MM"
            />
          </Field>
          <Field label="Team Lead name">
            <AutoTextInput disabled value={answers.supervisor_name || ''} />
          </Field>
          <Field label="Team Lead designation">
            <AutoTextInput disabled value={answers.supervisor_designation || ''} />
          </Field>
          <Field label="Evaluation period from">
            <DateInput disabled value={answers.period_from || ''} />
          </Field>
          <Field label="Evaluation period to">
            <DateInput disabled value={answers.period_to || ''} />
          </Field>
          <Field label="Date of evaluation">
            <DateInput disabled={locked} value={answers.date_of_evaluation || ''} onChange={(v) => set('date_of_evaluation', v)} />
          </Field>
          <Field label="Date of review meeting">
            <DateInput disabled={locked} value={answers.date_of_review_meeting || ''} onChange={(v) => set('date_of_review_meeting', v)} />
          </Field>
          <Field label="Review type" className="sm:col-span-2">
            <ChoiceRow disabled={locked} value={answers.review_type || ''} options={REVIEW_TYPES} onChange={(v) => set('review_type', v)} />
          </Field>
        </div>
      </Section>

      <Section
        id="team-sec-2"
        n="2"
        title="Evaluator Guidelines & Rating Scale"
        prevSection={TEAM_SECTIONS[0]}
        nextSection={TEAM_SECTIONS[2]}
        badge={
          <button
            type="button"
            onClick={() => setScaleOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-accent-text hover:underline cursor-pointer"
          >
            {scaleOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            {scaleOpen ? 'Hide scale' : 'Show scale (1–5)'}
          </button>
        }
      >
        <ol className="list-decimal pl-5 space-y-1.5 text-xs sm:text-sm text-fg-2">
          <li>Complete this form after a documented review discussion with each employee using the full 1–5 scale.</li>
          <li>Base every rating on observed performance, measurable results, and specific examples during the period.</li>
          <li>Provide written comments for any rating of 1, 2, or 5, and attach supporting evidence where possible.</li>
          <li>Treat this report as confidential; share only with the employee, reporting line, and HR.</li>
        </ol>
        {scaleOpen ? (
          <div className="mt-4">
            <GridTable headers={['Score', 'Rating', 'Description']}>
              {RATING_SCALE_DETAILS.map((row) => (
                <tr key={row.score}>
                  <td className="px-3 py-2 font-semibold text-fg">{row.score}</td>
                  <td className="px-3 py-2 font-medium text-fg">{row.label}</td>
                  <td className="px-3 py-2 text-fg-2">{row.desc}</td>
                </tr>
              ))}
            </GridTable>
          </div>
        ) : null}
      </Section>

      <Section
        id="team-sec-3"
        n="3"
        title="Team Member Evaluations"
        hint="Select a team member below to fill in their performance ratings, achievements, and improvement areas."
        prevSection={TEAM_SECTIONS[1]}
        nextSection={TEAM_SECTIONS[3]}
      >
        {members.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong p-8 text-center">
            <Users className="h-6 w-6 text-fg-muted mx-auto mb-2" />
            <p className="text-sm font-medium text-fg">No team members assigned</p>
            <p className="text-xs text-fg-muted mt-1">
              This team evaluation form is optional when you have no assigned team members. You can still add general comments and submit if needed.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2 pb-4 border-b border-border">
              {members.map((m, idx) => {
                const rated = countMemberRated(m);
                const complete = rated === TEAM_KEYS.length;
                const active = idx === safeMemberIdx;
                const hasMissingError = showValidation && !complete;
                return (
                  <button
                    key={m.user_id || idx}
                    type="button"
                    onClick={() => setActiveMemberIdx(idx)}
                    className={cn(
                      'inline-flex items-center gap-2 h-9 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-accent bg-accent text-accent-fg shadow-xs'
                        : hasMissingError
                          ? 'border-danger-bd bg-danger-bg text-danger-fg'
                          : 'border-border-strong bg-canvas text-fg-2 hover:bg-hover hover:text-fg',
                    )}
                  >
                    <span>{m.full_name || `Member ${idx + 1}`}</span>
                    <span
                      className={cn(
                        'px-1.5 py-0.5 rounded text-[10px] font-semibold',
                        active
                          ? 'bg-white/20 text-white'
                          : complete
                            ? 'bg-success-bg text-success-fg'
                            : 'bg-subtle text-fg-muted',
                      )}
                    >
                      {rated}/{TEAM_KEYS.length}
                    </span>
                  </button>
                );
              })}
            </div>

            {activeMember ? (
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-3">
                    Employee Details · {activeMember.full_name || `Member ${safeMemberIdx + 1}`}
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
                    <Field label="Employee name">
                      <AutoTextInput disabled value={activeMember.full_name || ''} />
                    </Field>
                    <Field label="Employee ID">
                      <TextInput
                        disabled={locked}
                        value={activeMember.employee_id || ''}
                        onChange={(e) => patchMember(safeMemberIdx, { employee_id: e.target.value })}
                      />
                    </Field>
                    <Field label="Job title">
                      <AutoTextInput
                        disabled={locked}
                        value={activeMember.job_title || ''}
                        onChange={(e) => patchMember(safeMemberIdx, { job_title: e.target.value })}
                      />
                    </Field>
                    <Field label="Department / Team">
                      <AutoTextInput
                        disabled={locked}
                        value={activeMember.department || ''}
                        onChange={(e) => patchMember(safeMemberIdx, { department: e.target.value })}
                      />
                    </Field>
                    <Field label="Date of joining">
                      <DateInput
                        disabled={locked}
                        value={activeMember.date_of_joining || ''}
                        onChange={(v) => patchMember(safeMemberIdx, { date_of_joining: v })}
                      />
                    </Field>
                    <Field label="Work mode">
                      <ChoiceRow
                        disabled={locked}
                        value={activeMember.work_mode || ''}
                        options={WORK_LOCATIONS}
                        onChange={(v) => patchMember(safeMemberIdx, { work_mode: v })}
                      />
                    </Field>
                    <Field label="Employment status" className="sm:col-span-2 lg:col-span-3">
                      <ChoiceRow
                        disabled={locked}
                        value={activeMember.employment_status || ''}
                        options={EMPLOYMENT_STATUSES}
                        onChange={(v) => patchMember(safeMemberIdx, { employment_status: v })}
                      />
                    </Field>
                  </div>
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                      Performance Ratings (1–5)
                    </h4>
                    <span className="text-xs text-fg-muted">
                      {countMemberRated(activeMember)}/{TEAM_KEYS.length} rated
                      {memberAvg !== null ? ` · Avg ${memberAvg.toFixed(1)} / 5` : ''}
                    </span>
                  </div>
                  <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                    {TEAM_KEYS.map((c) => {
                      const val = activeMember.ratings?.[c.key];
                      const missing = showValidation && (val == null || val === '');
                      return (
                        <div key={c.key} className="p-3.5 bg-canvas/40 flex flex-col lg:flex-row lg:items-center gap-3">
                          <div className="lg:w-[34%] min-w-0">
                            <p className="text-sm font-medium text-fg">
                              {c.label}
                              <span className="text-danger-fg ml-0.5">*</span>
                            </p>
                            {c.criteria ? <p className="text-xs text-fg-muted mt-0.5">{c.criteria}</p> : null}
                            {missing ? <p className="text-xs text-danger-fg mt-0.5">Rating required</p> : null}
                          </div>
                          <div className="lg:w-[28%] shrink-0">
                            <RatingPills
                              disabled={locked}
                              invalid={missing}
                              showSelectedLabel
                              value={val}
                              onChange={(n) => {
                                const nextRatings = { ...(activeMember.ratings || {}), [c.key]: n };
                                const nextAvg = computeAverageRating(nextRatings, TEAM_KEYS);
                                const patch: Record<string, unknown> = { ratings: nextRatings };
                                if (activeMember.final_score == null || activeMember.final_score === memberAvg) {
                                  patch.final_score = nextAvg;
                                  if (nextAvg !== null) {
                                    patch.overall_rating = overallRatingFromScore(nextAvg);
                                  }
                                }
                                patchMember(safeMemberIdx, patch);
                              }}
                            />
                          </div>
                          <div className="lg:flex-1 min-w-0">
                            <AutoTextInput
                              disabled={locked}
                              placeholder="Comments / evidence…"
                              value={activeMember.comments?.[c.key] || ''}
                              onChange={(e) =>
                                patchMember(safeMemberIdx, {
                                  comments: { ...(activeMember.comments || {}), [c.key]: e.target.value },
                                })
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-3 p-3.5 rounded-lg border border-border bg-subtle/40 grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                    <Field label="Final score (out of 5)">
                      <div className="flex items-center gap-2">
                        <TextInput
                          type="number"
                          min={1}
                          max={5}
                          step={0.1}
                          disabled={locked}
                          value={activeMember.final_score ?? ''}
                          onChange={(e) =>
                            patchMember(safeMemberIdx, {
                              final_score: e.target.value ? Number(e.target.value) : null,
                            })
                          }
                        />
                        {!locked && memberAvg !== null && activeMember.final_score !== memberAvg ? (
                          <button
                            type="button"
                            onClick={() =>
                              patchMember(safeMemberIdx, {
                                final_score: memberAvg,
                                overall_rating: overallRatingFromScore(memberAvg),
                              })
                            }
                            className="shrink-0 h-9 px-2.5 rounded-md border border-border-strong bg-surface text-xs font-medium text-accent-text hover:bg-accent-soft cursor-pointer"
                          >
                            Use avg ({memberAvg.toFixed(1)})
                          </button>
                        ) : null}
                      </div>
                    </Field>
                    <Field label="Overall rating for this employee">
                      <SelectInput
                        disabled={locked}
                        value={activeMember.overall_rating || ''}
                        placeholder="Select overall rating"
                        options={OVERALL_RATINGS.map((r) => ({ value: r, label: r }))}
                        onChange={(v) => patchMember(safeMemberIdx, { overall_rating: v })}
                      />
                    </Field>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-2.5">
                      Key Achievements
                    </h4>
                    <div className="space-y-2">
                      {activeAchievements.map((t, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <span className="w-5 text-xs text-fg-muted text-right shrink-0">{i + 1}.</span>
                          <AutoTextInput
                            disabled={locked}
                            placeholder={`Achievement ${i + 1}`}
                            value={t || ''}
                            onChange={(e) => {
                              const next = [...activeAchievements];
                              next[i] = e.target.value;
                              patchMember(safeMemberIdx, { achievements: next });
                            }}
                          />
                          {!locked && activeAchievements.length > 1 ? (
                            <RemoveRowButton
                              label={`Remove achievement ${i + 1}`}
                              onClick={() =>
                                patchMember(safeMemberIdx, {
                                  achievements: activeAchievements.filter((_, idx) => idx !== i),
                                })
                              }
                            />
                          ) : null}
                        </div>
                      ))}
                    </div>
                    {!locked ? (
                      <AddRowButton
                        label="Add achievement"
                        onClick={() => patchMember(safeMemberIdx, { achievements: [...activeAchievements, ''] })}
                      />
                    ) : null}
                  </div>

                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-2.5">
                      Strengths
                    </h4>
                    <div className="space-y-2">
                      {activeStrengths.map((t, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <span className="w-5 text-xs text-fg-muted text-right shrink-0">{i + 1}.</span>
                          <AutoTextInput
                            disabled={locked}
                            placeholder={`Strength ${i + 1}`}
                            value={t || ''}
                            onChange={(e) => {
                              const next = [...activeStrengths];
                              next[i] = e.target.value;
                              patchMember(safeMemberIdx, { strengths: next });
                            }}
                          />
                          {!locked && activeStrengths.length > 1 ? (
                            <RemoveRowButton
                              label={`Remove strength ${i + 1}`}
                              onClick={() =>
                                patchMember(safeMemberIdx, {
                                  strengths: activeStrengths.filter((_, idx) => idx !== i),
                                })
                              }
                            />
                          ) : null}
                        </div>
                      ))}
                    </div>
                    {!locked ? (
                      <AddRowButton
                        label="Add strength"
                        onClick={() => patchMember(safeMemberIdx, { strengths: [...activeStrengths, ''] })}
                      />
                    ) : null}
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-2.5">
                    Areas for Improvement
                  </h4>
                  <div className="space-y-2.5">
                    {activeImprovements.map((row, i) => (
                      <div key={i} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-start">
                        <div className="md:col-span-5 flex items-start gap-2">
                          <span className="w-5 pt-2 text-xs text-fg-muted text-right shrink-0">{i + 1}.</span>
                          <AutoTextInput
                            disabled={locked}
                            placeholder="Area / Observation"
                            value={row.area || ''}
                            onChange={(e) => {
                              const next = [...activeImprovements];
                              next[i] = { ...row, area: e.target.value };
                              patchMember(safeMemberIdx, { improvements: next });
                            }}
                          />
                        </div>
                        <div className="md:col-span-7 flex items-start gap-2">
                          <AutoTextInput
                            disabled={locked}
                            placeholder="Support or Action Required"
                            value={row.action || ''}
                            onChange={(e) => {
                              const next = [...activeImprovements];
                              next[i] = { ...row, action: e.target.value };
                              patchMember(safeMemberIdx, { improvements: next });
                            }}
                          />
                          {!locked && activeImprovements.length > 1 ? (
                            <RemoveRowButton
                              label={`Remove improvement ${i + 1}`}
                              onClick={() =>
                                patchMember(safeMemberIdx, {
                                  improvements: activeImprovements.filter((_, idx) => idx !== i),
                                })
                              }
                            />
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                  {!locked ? (
                    <AddRowButton
                      label="Add improvement area"
                      onClick={() =>
                        patchMember(safeMemberIdx, {
                          improvements: [...activeImprovements, { area: '', action: '' }],
                        })
                      }
                    />
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </Section>

      <Section id="team-sec-4" n="4" title="Review of Previous Goals" prevSection={TEAM_SECTIONS[2]} nextSection={TEAM_SECTIONS[4]}>
        <label className="inline-flex items-center gap-2 text-sm text-fg-2 mb-4 cursor-pointer select-none">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-border-strong accent-accent"
            disabled={locked}
            checked={Boolean(answers.previous_goals_na)}
            onChange={(e) => set('previous_goals_na', e.target.checked)}
          />
          Not applicable (first evaluation)
        </label>
        <div className={cn('space-y-3', answers.previous_goals_na && 'opacity-50 pointer-events-none')}>
          {previous.map((g, i) => (
            <div key={i} className="rounded-lg border border-border bg-subtle/30 p-3.5">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs font-semibold text-fg-2">Previous goal #{i + 1}</span>
                {!locked && previous.length > 1 ? (
                  <RemoveRowButton
                    label={`Remove previous goal ${i + 1}`}
                    onClick={() => set('previous_goals', previous.filter((_, idx) => idx !== i))}
                  />
                ) : null}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-start">
                <Field label="Goal set in last review" className="sm:col-span-2 lg:col-span-4">
                  <AutoTextInput
                    disabled={locked || Boolean(answers.previous_goals_na)}
                    value={g.goal || ''}
                    onChange={(e) => {
                      const next = [...previous];
                      next[i] = { ...g, goal: e.target.value };
                      set('previous_goals', next);
                    }}
                  />
                </Field>
                <Field label="Target date" className="lg:col-span-3">
                  <DateInput
                    disabled={locked || Boolean(answers.previous_goals_na)}
                    value={g.target_date || ''}
                    onChange={(v) => {
                      const next = [...previous];
                      next[i] = { ...g, target_date: v };
                      set('previous_goals', next);
                    }}
                  />
                </Field>
                <Field label="Status" className="lg:col-span-2">
                  <SelectInput
                    disabled={locked || Boolean(answers.previous_goals_na)}
                    value={g.status || ''}
                    placeholder="Select"
                    dropdownWidth="wide"
                    options={PREV_STATUS.map((s) => ({ value: s, label: s }))}
                    onChange={(v) => {
                      const next = [...previous];
                      next[i] = { ...g, status: v };
                      set('previous_goals', next);
                    }}
                  />
                </Field>
                <Field label="Remarks / Result" className="sm:col-span-2 lg:col-span-3">
                  <AutoTextInput
                    disabled={locked || Boolean(answers.previous_goals_na)}
                    value={g.remarks || ''}
                    onChange={(e) => {
                      const next = [...previous];
                      next[i] = { ...g, remarks: e.target.value };
                      set('previous_goals', next);
                    }}
                  />
                </Field>
              </div>
            </div>
          ))}
        </div>
        {!locked && !answers.previous_goals_na ? (
          <AddRowButton
            label="Add previous goal"
            onClick={() => set('previous_goals', [...previous, { goal: '', target_date: '', status: '', remarks: '' }])}
          />
        ) : null}
      </Section>

      <Section id="team-sec-5" n="5" title="Goals for the Next Period" hint="Set specific, measurable, achievable, relevant, and time-bound (SMART) goals agreed with the team." prevSection={TEAM_SECTIONS[3]} nextSection={TEAM_SECTIONS[5]}>
        <div className="space-y-3">
          {nextGoals.map((g, i) => (
            <div key={i} className="rounded-lg border border-border bg-subtle/30 p-3.5">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs font-semibold text-fg-2">Goal #{i + 1}</span>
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
                <Field label="Success measure" className="md:col-span-4">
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

      <Section id="team-sec-6" n="6" title="Training and Development Plan" prevSection={TEAM_SECTIONS[4]} nextSection={TEAM_SECTIONS[6]}>
        <div className="space-y-3">
          {training.map((t, i) => (
            <div key={i} className="rounded-lg border border-border bg-subtle/30 p-3.5">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs font-semibold text-fg-2">Plan item #{i + 1}</span>
                {!locked && training.length > 1 ? (
                  <RemoveRowButton
                    label={`Remove training item ${i + 1}`}
                    onClick={() => set('training_plan', training.filter((_, idx) => idx !== i))}
                  />
                ) : null}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                <Field label="Training / Development Need" className="md:col-span-5">
                  <AutoTextInput
                    disabled={locked}
                    value={t.need || ''}
                    onChange={(e) => {
                      const next = [...training];
                      next[i] = { ...t, need: e.target.value };
                      set('training_plan', next);
                    }}
                  />
                </Field>
                <Field label="Method (course, mentoring, on-the-job)" className="md:col-span-4">
                  <AutoTextInput
                    disabled={locked}
                    value={t.method || ''}
                    onChange={(e) => {
                      const next = [...training];
                      next[i] = { ...t, method: e.target.value };
                      set('training_plan', next);
                    }}
                  />
                </Field>
                <Field label="Timeline" className="md:col-span-3">
                  <AutoTextInput
                    disabled={locked}
                    value={t.timeline || ''}
                    onChange={(e) => {
                      const next = [...training];
                      next[i] = { ...t, timeline: e.target.value };
                      set('training_plan', next);
                    }}
                  />
                </Field>
              </div>
            </div>
          ))}
        </div>
        {!locked ? (
          <AddRowButton
            label="Add training item"
            onClick={() => set('training_plan', [...training, { need: '', method: '', timeline: '' }])}
          />
        ) : null}
      </Section>

      <Section id="team-sec-7" n="7" title="Overall Rating" prevSection={TEAM_SECTIONS[5]} nextSection={TEAM_SECTIONS[7]}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field label="Final weighted score / 5.0">
            <TextInput
              type="number"
              min={1}
              max={5}
              step={0.1}
              disabled={locked}
              value={answers.final_weighted_score ?? ''}
              onChange={(e) => set('final_weighted_score', e.target.value ? Number(e.target.value) : null)}
            />
          </Field>
          <Field label="Overall rating">
            <SelectInput
              disabled={locked}
              value={answers.overall_rating || ''}
              placeholder="Select overall rating"
              options={OVERALL_RATINGS.map((r) => ({ value: r, label: r }))}
              onChange={(v) => set('overall_rating', v)}
            />
          </Field>
        </div>
      </Section>

      <Section id="team-sec-8" n="8" title="Team Lead Recommendation & Comments" prevSection={TEAM_SECTIONS[6]}>
        <div className="space-y-4">
          <Field label="Recommendation">
            <ChoiceRow
              disabled={locked}
              value={answers.supervisor_recommendation || ''}
              options={RECS}
              onChange={(v) => set('supervisor_recommendation', v)}
            />
          </Field>
          {answers.supervisor_recommendation === 'Other' ? (
            <Field label="Specify other recommendation">
              <AutoTextInput
                disabled={locked}
                value={answers.supervisor_recommendation_other || ''}
                onChange={(e) => set('supervisor_recommendation_other', e.target.value)}
              />
            </Field>
          ) : null}
          <Field label="Team Lead comments">
            <TextArea
              disabled={locked}
              value={answers.supervisor_comments || ''}
              onChange={(e) => set('supervisor_comments', e.target.value)}
            />
          </Field>
        </div>
      </Section>
    </Paper>
  );
}

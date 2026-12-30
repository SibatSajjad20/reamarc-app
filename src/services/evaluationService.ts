import { apiClient } from './apiClient';

export interface EvaluationSettingsPerson {
  id: string;
  full_name: string;
  email?: string;
  role?: string;
  department?: string;
  designation?: string;
  employee_id?: string;
}

export interface EvaluationTeamLeadConfig {
  lead_user_id: string;
  member_ids: string[];
}

export interface EvaluationSettingsPayload {
  configured: boolean;
  team_leads: EvaluationTeamLeadConfig[];
  people: EvaluationSettingsPerson[];
  updated_at?: string | null;
  updated_by?: string | null;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const CYCLE_CACHE_TTL_MS = 30_000;
const cycleCache = new Map<string, { data: any; at: number }>();

export const evaluationService = {
  clearCycleCache() {
    cycleCache.clear();
  },
  async getCycle(cycleKey?: string) {
    const key = cycleKey || '__current__';
    const hit = cycleCache.get(key);
    if (hit && Date.now() - hit.at < CYCLE_CACHE_TTL_MS) {
      return hit.data;
    }
    const q = cycleKey ? `?cycle_key=${encodeURIComponent(cycleKey)}` : '';
    const data = await apiClient.get<any>(`/evaluations/cycle${q}`);
    cycleCache.set(key, { data, at: Date.now() });
    return data;
  },
  listCycles() {
    return apiClient.get<{ current: string; cycles: string[] }>('/evaluations/cycles');
  },
  getMine(formType: string, cycleKey?: string) {
    const q = new URLSearchParams({ form_type: formType });
    if (cycleKey) q.set('cycle_key', cycleKey);
    return apiClient.get<any>(`/evaluations/me?${q.toString()}`);
  },
  getPrefillContext(cycleKey?: string) {
    const q = cycleKey ? `?cycle_key=${encodeURIComponent(cycleKey)}` : '';
    return apiClient.get<any>(`/evaluations/me/prefill-context${q}`);
  },
  autofillMine(cycleKey?: string) {
    const q = cycleKey ? `?cycle_key=${encodeURIComponent(cycleKey)}` : '';
    return apiClient.post<any>(`/evaluations/me/autofill${q}`, undefined, { timeout: 45000 });
  },
  saveDraft(formType: string, answers: Record<string, unknown>, cycleKey?: string) {
    cycleCache.clear();
    return apiClient.put<any>('/evaluations/me', { form_type: formType, answers, cycle_key: cycleKey });
  },
  submit(formType: string, answers: Record<string, unknown>, cycleKey?: string) {
    cycleCache.clear();
    return apiClient.post<any>('/evaluations/me/submit', { form_type: formType, answers, cycle_key: cycleKey });
  },
  inbox(cycleKey?: string) {
    const q = cycleKey ? `?cycle_key=${encodeURIComponent(cycleKey)}` : '';
    return apiClient.get<any>(`/evaluations/inbox${q}`);
  },
  getSubmission(id: string) {
    return apiClient.get<any>(`/evaluations/submissions/${encodeURIComponent(id)}`);
  },
  addComment(id: string, body: string, reviewScore?: number) {
    return apiClient.post<any>(`/evaluations/submissions/${encodeURIComponent(id)}/comments`, {
      body,
      review_score: reviewScore ?? null,
    });
  },
  remind(userId: string, cycleKey?: string) {
    const q = cycleKey ? `?cycle_key=${encodeURIComponent(cycleKey)}` : '';
    return apiClient.post<any>(`/evaluations/remind/${encodeURIComponent(userId)}${q}`);
  },
  generate(cycleKey?: string) {
    return apiClient.post<any>('/evaluations/reports/generate', { cycle_key: cycleKey }, { timeout: 90000 });
  },
  getReport(cycleKey: string) {
    return apiClient.get<any>(`/evaluations/reports/${encodeURIComponent(cycleKey)}`);
  },
  async downloadMine(formType: string, cycleKey?: string) {
    const q = new URLSearchParams({ form_type: formType });
    if (cycleKey) q.set('cycle_key', cycleKey);
    const blob = await apiClient.getBlob(`/evaluations/me/export?${q.toString()}`);
    triggerDownload(blob, `evaluation-${formType}.pdf`);
  },
  async downloadSubmission(id: string) {
    const blob = await apiClient.getBlob(`/evaluations/submissions/${encodeURIComponent(id)}/export`);
    triggerDownload(blob, `evaluation-${id}.pdf`);
  },
  async downloadSummary(cycleKey: string) {
    const blob = await apiClient.getBlob(`/evaluations/reports/${encodeURIComponent(cycleKey)}/pdf`, { timeout: 90000 });
    triggerDownload(blob, `Self_Evaluation_Summary_${cycleKey}.pdf`);
  },
  importPdf(formType: string, file: File, cycleKey?: string) {
    const q = new URLSearchParams({ form_type: formType });
    if (cycleKey) q.set('cycle_key', cycleKey);
    const fd = new FormData();
    fd.append('file', file);
    return apiClient.upload<any>(`/evaluations/me/import-pdf?${q.toString()}`, fd);
  },
  removeUploadedPdf(formType: string, cycleKey?: string) {
    const q = new URLSearchParams({ form_type: formType });
    if (cycleKey) q.set('cycle_key', cycleKey);
    return apiClient.delete<any>(`/evaluations/me/uploaded-pdf?${q.toString()}`);
  },
  getMyUploadedPdfBlob(formType: string, cycleKey?: string) {
    const q = new URLSearchParams({ form_type: formType });
    if (cycleKey) q.set('cycle_key', cycleKey);
    return apiClient.getBlob(`/evaluations/me/uploaded-pdf?${q.toString()}`);
  },
  getSubmissionUploadedPdfBlob(id: string) {
    return apiClient.getBlob(`/evaluations/submissions/${encodeURIComponent(id)}/uploaded-pdf`);
  },
  async downloadSubmissionUploadedPdf(id: string, filename?: string) {
    const blob = await apiClient.getBlob(`/evaluations/submissions/${encodeURIComponent(id)}/uploaded-pdf?download=true`);
    triggerDownload(blob, filename || `evaluation-${id}-uploaded.pdf`);
  },
  getSettings() {
    return apiClient.get<EvaluationSettingsPayload>('/evaluations/settings');
  },
  saveSettings(teamLeads: EvaluationTeamLeadConfig[]) {
    cycleCache.clear();
    return apiClient.put<EvaluationSettingsPayload>('/evaluations/settings', {
      team_leads: teamLeads,
    });
  },
};

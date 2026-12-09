import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../../src/theme';
import { useAuth } from '../../../src/context/AuthContext';
import { canAccessCrm, canAssignCrmLeads, canReopenCrmLeads } from '../../../src/lib/roles';
import { toSafeHttpsUrl } from '../../../src/lib/safeUrl';
import { crmApi } from '../../../src/lib/crmApi';
import { KeyboardAvoidingContainer, KeyboardAwareScrollView } from '../../../src/ui/KeyboardAware';
import type {
  CrmDeal,
  CrmDealCreatePayload,
  CrmLeadDetail,
  CrmPipelineStage,
  CrmTemplate,
} from '../../../src/types/crm';
import { CallLogModal } from '../../../src/components/crm/CallLogModal';
import { LostReasonModal } from '../../../src/components/crm/LostReasonModal';
import { DealModal } from '../../../src/components/crm/DealModal';
import { ClientWorkspaceModal } from '../../../src/components/crm/ClientWorkspaceModal';
import { CreateLeadModal } from '../../../src/components/crm/CreateLeadModal';
import { StageSheet } from '../../../src/components/crm/StageSheet';
import { FollowUpSheet } from '../../../src/components/crm/FollowUpSheet';
import { WhatsAppTemplateSheet } from '../../../src/components/crm/WhatsAppTemplateSheet';
import { openWhatsApp } from '../../../src/lib/whatsapp';
import {
  formatCrmStage,
  formatLeadOutcome,
  formatDealMoney,
  formatFollowUp,
  formatPhoneDisplay,
  getOutreachStatus,
  relativeTime,
  titleCaseName,
} from '../../../src/ui/format';
import { PipelineLeadDetailSkeleton } from '../../../src/ui/Skeleton';
import {
  getCachedLeadDetail,
  getCachedPipeline,
  isCrmCacheStale,
  setCachedLeadDetail,
  setCachedPipeline,
  updateCachedLeadStage,
} from '../../../src/lib/crmCache';

function Field({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text style={[styles.fieldValue, valueColor ? { color: valueColor } : null]}>{value}</Text>
    </View>
  );
}

export default function LeadDetailScreen() {
  const router = useRouter();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = typeof rawId === 'string' ? rawId : Array.isArray(rawId) ? rawId[0] : '';
  const { user } = useAuth();
  const hasAccess = canAccessCrm(user);
  const canAssign = canAssignCrmLeads(user);

  const [lead, setLead] = useState<CrmLeadDetail | null>(null);
  const [stages, setStages] = useState<CrmPipelineStage[]>([]);
  const [deals, setDeals] = useState<CrmDeal[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'overview' | 'deals' | 'timeline'>('overview');

  const [newNote, setNewNote] = useState('');
  const [postingNote, setPostingNote] = useState(false);

  const [stageSheetOpen, setStageSheetOpen] = useState(false);
  const [followUpSheetOpen, setFollowUpSheetOpen] = useState(false);
  const [waSheetOpen, setWaSheetOpen] = useState(false);
  const [templates, setTemplates] = useState<CrmTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [lostModalOpen, setLostModalOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashReason, setTrashReason] = useState('');
  const [dealModalOpen, setDealModalOpen] = useState(false);
  const [clientFormOpen, setClientFormOpen] = useState(false);
  const [callLogOpen, setCallLogOpen] = useState(false);
  const [updatingStageId, setUpdatingStageId] = useState<string | null>(null);
  const isUpdatingStageRef = useRef(false);

  // Safety watchdog: ensure loading never gets permanently stuck
  useEffect(() => {
    if (!loading) return;
    const watchdog = setTimeout(() => {
      setLoading(false);
    }, 6000);
    return () => clearTimeout(watchdog);
  }, [loading]);

  const promptedFormFor = useRef<string | null>(null);
  useEffect(() => {
    if (!lead || lead.form_completed_at || lead.outcome) return;
    if (promptedFormFor.current === lead.id) return;
    promptedFormFor.current = lead.id;
    setFormOpen(true);
  }, [lead]);

  const loadLead = useCallback(async (opts?: { force?: boolean }) => {
    if (!id || !hasAccess) return;

    // Cache-first paint
    if (!opts?.force) {
      const cached = getCachedLeadDetail(id);
      if (cached) {
        setLead(cached.data);
        setLoading(false);
      }
      const cachedPipe = getCachedPipeline();
      if (cachedPipe?.data.stages?.length) {
        setStages(cachedPipe.data.stages);
      }
    }

    try {
      const cachedPipe = getCachedPipeline();
      const pipeFresh = cachedPipe && !isCrmCacheStale(cachedPipe) && !opts?.force;

      const [data, pipe, dealRes] = await Promise.all([
        crmApi.getLead(id),
        pipeFresh
          ? Promise.resolve(cachedPipe!.data.stages)
          : crmApi.getPipeline().catch(() => cachedPipe?.data.stages || []),
        crmApi.listDeals({ lead_id: id }).catch(() => ({ deals: [], total_count: 0, total_value: 0 })),
      ]);
      setLead(data);
      setStages(pipe);
      setDeals(dealRes.deals || []);
      setCachedLeadDetail(id, data);
      if (!pipeFresh && Array.isArray(pipe)) {
        setCachedPipeline({
          stages: pipe,
          dealStages: cachedPipe?.data.dealStages || [],
        });
      }
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not load lead.');
    } finally {
      setLoading(false);
    }
  }, [id, hasAccess]);

  useEffect(() => {
    loadLead();
  }, [loadLead]);

  const openWhatsAppSheet = async () => {
    if (!lead || !lead.phone_valid || !lead.phone_e164) {
      Alert.alert('Invalid Phone', 'This lead does not have a valid phone number.');
      return;
    }
    setWaSheetOpen(true);
    if (templates.length === 0) {
      setTemplatesLoading(true);
      try {
        const list = await crmApi.listTemplates();
        setTemplates(list);
      } catch {
        setTemplates([]);
      } finally {
        setTemplatesLoading(false);
      }
    }
  };

  const handleWhatsAppSelect = async (templateId: string | null) => {
    if (!lead || !lead.phone_e164) return;
    setWaSheetOpen(false);
    try {
      if (templateId === null) {
        // Chat only — still log outreach, open without prefilled text
        await crmApi.logWhatsappOpened(lead.id);
        setLead((prev) => (prev ? { ...prev, whatsapp_opened_at: new Date().toISOString() } : prev));
        await openWhatsApp({ phoneE164: lead.phone_e164, text: '' });
        loadLead();
        return;
      }

      const res = await crmApi.logWhatsappOpened(lead.id, templateId);
      setLead((prev) => (prev ? { ...prev, whatsapp_opened_at: new Date().toISOString() } : prev));
      await openWhatsApp({
        phoneE164: lead.phone_e164,
        waUrl: res.wa_url,
        text: res.rendered_text,
      });
      loadLead();
    } catch (err: any) {
      Alert.alert('WhatsApp Error', err?.message || 'Could not initiate WhatsApp.');
    }
  };

  const handleSetFollowUp = async (iso: string | null) => {
    if (!lead) return;
    try {
      const updated = await crmApi.setFollowUp(lead.id, iso);
      setLead((prev) => (prev ? { ...prev, ...updated } : prev));
      loadLead();
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not update follow-up.');
      throw err;
    }
  };

  const handleCall = async () => {
    if (!lead?.phone_e164) {
      Alert.alert('No Phone', 'This lead does not have a valid phone number.');
      return;
    }
    const cleanPhone = lead.phone_e164.replace(/\D/g, '');
    try {
      await Linking.openURL(`tel:+${cleanPhone}`);
      setCallLogOpen(true);
    } catch (err: any) {
      Alert.alert('Call Error', err?.message || 'Could not open phone dialer.');
    }
  };

  const handleSaveCallLog = async (outcome: string, note?: string) => {
    if (!lead) return;
    try {
      const outcomeNote = `[Call: ${outcome.replace(/_/g, ' ')}] ${note || ''}`.trim();
      await crmApi.addNote(lead.id, outcomeNote);
      if (outcome === 'connected') {
        await crmApi.markContacted(lead.id);
      }
      loadLead();
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not log call.');
    }
  };

  const handleMarkContacted = async () => {
    if (!lead) return;
    try {
      await crmApi.markContacted(lead.id);
      setLead((prev) => (prev ? { ...prev, contacted: true } : prev));
      loadLead();
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not mark contacted.');
    }
  };

  const handleClaim = async () => {
    if (!lead) return;
    try {
      const updated = await crmApi.claimLead(lead.id);
      setLead((prev) => (prev ? { ...prev, ...updated } : prev));
      Alert.alert('Claimed', 'You have claimed this lead.');
      loadLead();
    } catch (err: any) {
      Alert.alert('Claim Failed', err?.message || 'Could not claim lead.');
    }
  };

  const doExecuteStageChange = async (newStage: string, currentLead: NonNullable<typeof lead>) => {
    if (isUpdatingStageRef.current) return;
    isUpdatingStageRef.current = true;
    setUpdatingStageId(newStage);
    setStageSheetOpen(false);
    const previousStage = currentLead.stage;

    // 1. Optimistic UI update
    setLead((prev) => (prev ? { ...prev, stage: newStage } : prev));
    updateCachedLeadStage(currentLead.id, newStage);

    try {
      // 2. Persist to backend without triggering full 3-call reload
      const updated = await crmApi.updateLead(currentLead.id, { stage: newStage });
      setLead((prev) => (prev ? { ...prev, ...updated } : prev));
      setCachedLeadDetail(currentLead.id, {
        ...currentLead,
        ...updated,
        stage: newStage,
      });
    } catch (err: any) {
      // 3. Rollback on failure
      setLead((prev) => (prev ? { ...prev, stage: previousStage } : prev));
      updateCachedLeadStage(currentLead.id, previousStage);
      Alert.alert(
        'Update Failed',
        err?.message || 'Could not update stage. Please try again.'
      );
    } finally {
      isUpdatingStageRef.current = false;
      setUpdatingStageId(null);
    }
  };

  const handleRequestChangeStage = useCallback(
    (newStage: string, stageName?: string) => {
      if (!lead || isUpdatingStageRef.current) return;
      if (newStage === lead.stage) {
        setStageSheetOpen(false);
        return;
      }
      const targetName = stageName || formatCrmStage(newStage);
      Alert.alert(
        'Change Stage',
        `Move ${lead.name} to ${targetName}?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Move Stage',
            onPress: () => doExecuteStageChange(newStage, lead),
          },
        ]
      );
    },
    [lead]
  );

  const handleMarkWon = () => {
    if (!lead) return;
    setStageSheetOpen(false);
    if (lead.converted_workspace_id) {
      Alert.alert('Already a client', `${lead.name} already has a workspace.`);
      return;
    }
    setClientFormOpen(true);
  };

  const handleMarkLost = async (reason: string, note?: string) => {
    if (!lead) return;
    try {
      await crmApi.setOutcome(lead.id, 'lost', reason, note);
      loadLead({ force: true });
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not mark lost.');
    }
  };

  const handleSaveForm = async (payload: import('../../../src/types/crm').CrmLeadCreatePayload) => {
    if (!lead) return;
    const { assigned_to: _ignored, ...fields } = payload;
    const updated = await crmApi.updateLead(lead.id, { ...fields, mark_form_complete: true });
    setLead((prev) => (prev ? { ...prev, ...updated } : prev));
    setFormOpen(false);
  };

  const handleTrash = async () => {
    if (!lead || trashReason.trim().length < 10) return;
    try {
      const updated = await crmApi.trashLead(lead.id, trashReason.trim());
      setLead((prev) => (prev ? { ...prev, ...updated } : prev));
      setTrashOpen(false);
      setTrashReason('');
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not trash this lead.');
    }
  };

  const handleAddNote = async () => {
    if (!lead || !newNote.trim()) return;
    setPostingNote(true);
    try {
      await crmApi.addNote(lead.id, newNote.trim());
      setNewNote('');
      loadLead({ force: true });
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not post note.');
    } finally {
      setPostingNote(false);
    }
  };

  const handleCreateDeal = async (payload: CrmDealCreatePayload) => {
    if (!lead || lead.outcome !== 'won') {
      throw new Error('Mark this lead as won before creating a deal.');
    }
    await crmApi.createDeal(lead.id, payload);
    loadLead({ force: true });
  };

  const handleReopen = async () => {
    if (!lead) return;
    const targetStage = stages.some((stage) => stage.id === lead.stage) ? lead.stage : 'contacted';
    try {
      const updated = await crmApi.reopenLead(lead.id, targetStage);
      setLead((prev) => (prev ? { ...prev, ...updated, outcome: null } : prev));
      loadLead({ force: true });
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not reopen this lead.');
    }
  };

  if (!hasAccess) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <Text style={styles.deniedTitle}>Access restricted</Text>
      </SafeAreaView>
    );
  }

  if (loading || !lead) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <PipelineLeadDetailSkeleton />
      </SafeAreaView>
    );
  }

  const outreach = getOutreachStatus(lead);
  const outreachColor =
    outreach.tone === 'emerald'
      ? theme.emerald
      : outreach.tone === 'amber'
        ? theme.amber
        : theme.textMuted;
  const displayName = titleCaseName(lead.name);
  const closed = Boolean(lead.outcome);
  const canReopen = canReopenCrmLeads(user);
  const stageLabel = closed ? formatLeadOutcome(lead.outcome) : formatCrmStage(lead.stage);
  const isUnassigned = !lead.assigned_to;
  const activities = lead.activities || [];

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingContainer style={styles.flex}>
        <View style={styles.topBar}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => router.back()}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>

          <View style={styles.topBarTitleContainer}>
            <Text style={styles.topBarTitle} numberOfLines={1}>
              {displayName}
            </Text>
            {lead.company ? (
              <Text style={styles.topBarSubtitle} numberOfLines={1}>
                {lead.company}
              </Text>
            ) : null}
          </View>

          {!lead.outcome && canAssign ? (
            <TouchableOpacity
              style={styles.trashIconBtn}
              onPress={() => setTrashOpen(true)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="trash-outline" size={18} color={theme.rose} />
            </TouchableOpacity>
          ) : null}

          {closed || !canAssign ? (
            <View style={styles.closedStatusPill}>
              <Text style={styles.closedStatusText} numberOfLines={1}>
                {stageLabel}
              </Text>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.stagePickerBtn}
              onPress={() => setStageSheetOpen(true)}
            >
              <Text style={styles.stagePickerText} numberOfLines={1}>
                {stageLabel}
              </Text>
              <Ionicons name="chevron-down" size={14} color={theme.primary} />
            </TouchableOpacity>
          )}
        </View>

        <View style={styles.tabBar}>
          {(
            [
              { id: 'overview' as const, label: 'Overview', icon: 'information-circle-outline' },
              { id: 'deals' as const, label: `Deals (${deals.length})`, icon: 'briefcase-outline' },
              {
                id: 'timeline' as const,
                label: `Timeline (${activities.length})`,
                icon: 'time-outline',
              },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <TouchableOpacity
                key={tab.id}
                style={[styles.tabItem, active ? styles.tabItemActive : null]}
                onPress={() => setActiveTab(tab.id)}
              >
                <Ionicons
                  name={tab.icon}
                  size={16}
                  color={active ? theme.primary : theme.textMuted}
                />
                <Text style={[styles.tabItemText, active ? styles.tabItemTextActive : null]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <KeyboardAwareScrollView
          style={styles.bodyScroll}
          contentContainerStyle={styles.bodyContent}
          extraScrollHeight={40}
          extraBottomPadding={32}
        >
          {activeTab === 'overview' && (
            <View style={styles.sectionContainer}>
              {lead.outcome === 'won' && !lead.converted_workspace_id ? (
                <TouchableOpacity style={styles.formBtn} onPress={() => setClientFormOpen(true)}>
                  <Ionicons name="business-outline" size={16} color={theme.primary} />
                  <Text style={styles.formBtnText}>Complete client workspace</Text>
                </TouchableOpacity>
              ) : null}
              {!closed ? (
                <TouchableOpacity style={styles.formBtn} onPress={() => setFormOpen(true)}>
                  <Ionicons name="document-text-outline" size={16} color={theme.primary} />
                  <Text style={styles.formBtnText}>
                    {lead.form_completed_at ? 'Edit form' : 'Fill form'}
                  </Text>
                </TouchableOpacity>
              ) : null}
              {/* Scheduled Meeting Card (Video Consultation / Meeting Scheduler) */}
              {lead.meeting ? (
                <View
                  style={[
                    styles.meetingCard,
                    lead.meeting.status === 'canceled'
                      ? styles.meetingCardCanceled
                      : styles.meetingCardActive,
                  ]}
                >
                  <View style={styles.meetingCardHeaderRow}>
                    <View
                      style={[
                        styles.meetingStatusBadge,
                        lead.meeting.status === 'canceled'
                          ? styles.meetingStatusBadgeCanceled
                          : styles.meetingStatusBadgeActive,
                      ]}
                    >
                      <Ionicons
                        name="videocam"
                        size={12}
                        color={lead.meeting.status === 'canceled' ? theme.rose : theme.emerald}
                      />
                      <Text
                        style={[
                          styles.meetingStatusText,
                          lead.meeting.status === 'canceled'
                            ? styles.meetingStatusCanceledText
                            : styles.meetingStatusActiveText,
                        ]}
                      >
                        {lead.meeting.status === 'canceled' ? 'MEETING CANCELED' : 'UPCOMING MEETING'}
                      </Text>
                    </View>

                    {lead.meeting.timezone ? (
                      <Text style={styles.meetingTzText}>({lead.meeting.timezone})</Text>
                    ) : null}
                  </View>

                  <View style={styles.meetingTitleRow}>
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <Text style={styles.meetingTitleText} numberOfLines={2}>
                        {lead.meeting.event_name || 'Consultancy Session'}
                      </Text>
                      {lead.meeting.host_name ? (
                        <Text style={styles.meetingHostText}>
                          Host: <Text style={styles.meetingHostName}>{lead.meeting.host_name}</Text>
                        </Text>
                      ) : null}
                    </View>

                    {toSafeHttpsUrl(lead.meeting.join_url) && lead.meeting.status !== 'canceled' ? (
                      <TouchableOpacity
                        style={styles.joinCallBtn}
                        onPress={() => {
                          const url = toSafeHttpsUrl(lead.meeting?.join_url);
                          if (!url) return;
                          Linking.openURL(url).catch((err) =>
                            Alert.alert('Cannot Open Link', err?.message || 'Failed to open meeting link')
                          );
                        }}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="videocam" size={13} color={theme.onPrimary} />
                        <Text style={styles.joinCallBtnText}>Join Call</Text>
                        <Ionicons name="open-outline" size={11} color={theme.onPrimary} style={{ opacity: 0.85 }} />
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  {lead.meeting.start_time ? (
                    <View
                      style={[
                        styles.meetingTimeBanner,
                        lead.meeting.status === 'canceled'
                          ? styles.meetingTimeBannerCanceled
                          : styles.meetingTimeBannerActive,
                      ]}
                    >
                      <Ionicons
                        name="time-outline"
                        size={14}
                        color={lead.meeting.status === 'canceled' ? theme.rose : theme.emerald}
                      />
                      <Text
                        style={[
                          styles.meetingTimeBannerText,
                          lead.meeting.status === 'canceled'
                            ? styles.meetingTimeBannerTextCanceled
                            : styles.meetingTimeBannerTextActive,
                        ]}
                      >
                        {new Date(lead.meeting.start_time).toLocaleDateString(undefined, {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}{' '}
                        at{' '}
                        {new Date(lead.meeting.start_time).toLocaleTimeString(undefined, {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {lead.meeting.end_time ? (
                          ` – ${new Date(lead.meeting.end_time).toLocaleTimeString(undefined, {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        ) : null}
                      </Text>
                    </View>
                  ) : null}

                  {lead.meeting.status === 'canceled' && lead.meeting.cancellation_reason ? (
                    <View style={styles.cancellationBox}>
                      <Text style={styles.cancellationText}>
                        <Text style={{ fontWeight: '700' }}>Reason: </Text>
                        {lead.meeting.cancellation_reason}
                      </Text>
                    </View>
                  ) : null}

                  {lead.meeting.questions_and_answers && lead.meeting.questions_and_answers.length > 0 ? (
                    <View style={styles.bookingQaContainer}>
                      <Text style={styles.bookingQaHeader}>BOOKING FORM RESPONSES</Text>
                      {lead.meeting.questions_and_answers.map((qa, idx) => (
                        <View key={idx} style={styles.bookingQaItem}>
                          <Text style={styles.bookingQaQuestion}>{qa.question}</Text>
                          <Text style={styles.bookingQaAnswer}>{qa.answer}</Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.infoCard}>
                <Text style={styles.cardHeader}>Contact</Text>
                <Field label="Phone" value={formatPhoneDisplay(lead.phone_e164 || lead.phone_raw)} />
                <Field label="Email" value={lead.email || '—'} />
                <Field label="City" value={lead.city || '—'} />
                {lead.no_website ? (
                  <Field label="Website" value="No website" />
                ) : lead.website ? (
                  <View style={styles.field}>
                    <Text style={styles.fieldLabel}>Website</Text>
                    <TouchableOpacity
                      onPress={() => {
                        const url = toSafeHttpsUrl(lead.website);
                        if (!url) return;
                        Linking.openURL(url).catch(() => {});
                      }}
                    >
                      <Text style={[styles.fieldValue, { color: theme.primary }]}>{lead.website}</Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>

              <View style={styles.infoCard}>
                <Text style={styles.cardHeader}>Requirement</Text>
                <Field label="Service" value={(lead.help_with || []).join(', ') || lead.service || '—'} />
                {lead.role ? <Field label="Role" value={lead.role} /> : null}
                {lead.industry ? <Field label="Business" value={lead.industry} /> : null}
                {lead.business_stage ? <Field label="Stage" value={lead.business_stage} /> : null}
                {lead.employee_count ? <Field label="Employees" value={lead.employee_count} /> : null}
                {lead.sales_team ? <Field label="Sales team" value={lead.sales_team} /> : null}
                {lead.objective ? <Field label="Objective" value={lead.objective} /> : null}
                {lead.start_timeline ? <Field label="Start" value={lead.start_timeline} /> : null}
                {lead.budget ? <Field label="Budget" value={lead.budget} /> : null}
                {(lead.form_answers || []).map((answer) => (
                  <Field key={answer.label} label={answer.label} value={answer.value} />
                ))}
                {lead.brief ? <Field label="Need" value={lead.brief} /> : null}
                <Field
                  label="Source"
                  value={lead.source ? titleCaseName(lead.source) : 'Manual'}
                />
                <Field
                  label="Assigned to"
                  value={lead.assigned_to_name || 'Unassigned'}
                />
                <Field
                  label="Outreach"
                  value={outreach.label}
                  valueColor={outreachColor}
                />
              </View>

              <View style={styles.infoCard}>
                <View style={styles.cardHeaderRow}>
                  <Text style={styles.cardHeader}>Follow-up</Text>
                  {!closed ? (
                    <TouchableOpacity
                      style={styles.inlineAction}
                      onPress={() => setFollowUpSheetOpen(true)}
                    >
                      <Ionicons name="calendar-outline" size={14} color={theme.primary} />
                      <Text style={styles.inlineActionText}>
                        {lead.next_follow_up_at ? 'Change' : 'Set'}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
                <Field
                  label="Next follow-up"
                  value={formatFollowUp(lead.next_follow_up_at)}
                />
                <Field
                  label="Last activity"
                  value={lead.last_activity_at ? relativeTime(lead.last_activity_at) || '—' : '—'}
                />
              </View>
            </View>
          )}

          {activeTab === 'deals' && (
            <View style={styles.sectionContainer}>
              {lead.outcome === 'won' && canAssign ? (
                <TouchableOpacity style={styles.addDealBtn} onPress={() => setDealModalOpen(true)}>
                  <Ionicons name="add-circle" size={18} color={theme.primary} />
                  <Text style={styles.addDealText}>Create deal</Text>
                </TouchableOpacity>
              ) : lead.outcome !== 'won' ? (
                <Text style={styles.dealLockedText}>
                  Mark this lead as won before a deal can be created.
                </Text>
              ) : null}

              {deals.map((d) => (
                <View key={d.id} style={styles.dealCardItem}>
                  <View style={styles.dealItemHeader}>
                    <Text style={styles.dealItemTitle}>{d.title}</Text>
                    <Text style={styles.dealItemValue}>
                      {formatDealMoney(d.value, d.currency)}
                    </Text>
                  </View>
                  <View style={styles.dealItemMeta}>
                    <Text style={styles.dealItemStage}>{formatCrmStage(d.stage)}</Text>
                    <Text style={styles.dealItemBilling}>
                      {d.billing_type === 'retainer' ? 'Retainer' : 'Project'}
                    </Text>
                    {d.approval_status === 'pending_operations' ? (
                      <Text style={styles.dealPendingText}>Pending ops</Text>
                    ) : null}
                  </View>
                </View>
              ))}

              {deals.length === 0 && lead.outcome === 'won' ? (
                <View style={styles.emptyTabBox}>
                  <Ionicons name="briefcase-outline" size={32} color={theme.textMuted} />
                  <Text style={styles.emptyTabText}>No deals yet. Create one for this won lead.</Text>
                </View>
              ) : null}
            </View>
          )}

          {activeTab === 'timeline' && (
            <View style={styles.sectionContainer}>
              <View style={styles.noteComposer}>
                <TextInput
                  style={styles.noteInput}
                  placeholder="Add a note, call summary, or next action..."
                  placeholderTextColor={theme.textMuted}
                  keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                  multiline
                  value={newNote}
                  onChangeText={setNewNote}
                />
                <TouchableOpacity
                  style={[
                    styles.notePostBtn,
                    !newNote.trim() || postingNote ? styles.disabledBtn : null,
                  ]}
                  onPress={handleAddNote}
                  disabled={!newNote.trim() || postingNote}
                >
                  {postingNote ? (
                    <ActivityIndicator size="small" color={theme.onPrimary} />
                  ) : (
                    <Ionicons name="send" size={16} color={theme.onPrimary} />
                  )}
                </TouchableOpacity>
              </View>

              <View style={styles.activityFeed}>
                {activities.map((act, index) => (
                  <View key={act.id} style={styles.activityItem}>
                    <View style={styles.timelineRail}>
                      <View style={styles.activityDot} />
                      {index < activities.length - 1 ? <View style={styles.timelineLine} /> : null}
                    </View>
                    <View style={styles.activityBody}>
                      <View style={styles.activityHeaderRow}>
                        <Text style={styles.activityActor} numberOfLines={1}>
                          {act.actor_name || 'System'}
                        </Text>
                        <Text style={styles.activityTime}>{relativeTime(act.created_at)}</Text>
                      </View>
                      <Text style={styles.activityText}>{act.body}</Text>
                    </View>
                  </View>
                ))}
                {activities.length === 0 ? (
                  <View style={styles.emptyTabBox}>
                    <Ionicons name="time-outline" size={32} color={theme.textMuted} />
                    <Text style={styles.emptyTabText}>No activity yet.</Text>
                    <Text style={styles.emptyTabHint}>
                      Log a note, call summary, or next action above to start tracking this lead.
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          )}
        </KeyboardAwareScrollView>

        <View style={styles.bottomBar}>
          {closed ? (
            canReopen ? (
              <TouchableOpacity style={styles.reopenBtn} onPress={handleReopen}>
                <Ionicons name="refresh" size={18} color={theme.onPrimary} />
                <Text style={styles.heroBtnText}>Reopen</Text>
              </TouchableOpacity>
            ) : (
              <Text style={styles.closedHint}>Closed. An admin can reopen this lead.</Text>
            )
          ) : isUnassigned ? (
            <TouchableOpacity style={styles.claimHeroBtn} onPress={handleClaim}>
              <Ionicons name="hand-right" size={18} color={theme.onPrimary} />
              <Text style={styles.heroBtnText}>Claim lead</Text>
            </TouchableOpacity>
          ) : (
            <>
              {!lead.contacted ? (
                <TouchableOpacity style={styles.markContactedBtn} onPress={handleMarkContacted}>
                  <Ionicons name="checkmark-done" size={16} color={theme.slate} />
                  <Text style={styles.markContactedText}>Mark contacted</Text>
                </TouchableOpacity>
              ) : null}

              <View style={styles.primaryActions}>
                {lead.phone_valid ? (
                  <TouchableOpacity style={styles.whatsappHeroBtn} onPress={openWhatsAppSheet}>
                    <Ionicons name="logo-whatsapp" size={18} color={theme.onPrimary} />
                    <Text style={styles.heroBtnText}>WhatsApp</Text>
                  </TouchableOpacity>
                ) : null}

                {lead.phone_e164 ? (
                  <TouchableOpacity style={styles.callHeroBtn} onPress={handleCall}>
                    <Ionicons name="call" size={18} color={theme.onPrimary} />
                    <Text style={styles.heroBtnText}>Call</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </>
          )}
        </View>

        <StageSheet
          visible={stageSheetOpen}
          stages={stages}
          currentStage={lead.stage}
          outcome={lead.outcome}
          leadName={lead.name}
          updatingStageId={updatingStageId}
          onClose={() => {
            if (!updatingStageId) setStageSheetOpen(false);
          }}
          onSelectStage={handleRequestChangeStage}
          onMarkWon={handleMarkWon}
          onMarkLost={() => {
            setStageSheetOpen(false);
            setLostModalOpen(true);
          }}
        />

        <FollowUpSheet
          visible={followUpSheetOpen}
          currentFollowUp={lead.next_follow_up_at}
          onClose={() => setFollowUpSheetOpen(false)}
          onSave={handleSetFollowUp}
        />

        <WhatsAppTemplateSheet
          visible={waSheetOpen}
          templates={templates}
          loading={templatesLoading}
          leadName={displayName}
          onClose={() => setWaSheetOpen(false)}
          onSelect={handleWhatsAppSelect}
        />

        <CallLogModal
          visible={callLogOpen}
          lead={lead}
          onClose={() => setCallLogOpen(false)}
          onLogOutcome={handleSaveCallLog}
        />

        <LostReasonModal
          visible={lostModalOpen}
          onClose={() => setLostModalOpen(false)}
          onSubmit={handleMarkLost}
        />

        <CreateLeadModal
          visible={formOpen}
          mode="edit"
          initialLead={lead}
          assignees={[]}
          canAssign={false}
          onClose={() => setFormOpen(false)}
          onSubmit={handleSaveForm}
        />

        <Modal visible={trashOpen} transparent animationType="fade" onRequestClose={() => setTrashOpen(false)}>
          <KeyboardAvoidingContainer style={styles.trashBackdrop}>
            <View style={styles.trashCard}>
              <Text style={styles.trashTitle}>Trash {displayName}</Text>
              <Text style={styles.trashHint}>Write why this lead is being trashed. This is not a lost deal.</Text>
              <TextInput
                style={styles.trashInput}
                value={trashReason}
                onChangeText={setTrashReason}
                placeholder="Reason"
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                multiline
              />
              <View style={styles.trashActions}>
                <TouchableOpacity onPress={() => setTrashOpen(false)}>
                  <Text style={styles.trashCancel}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => void handleTrash()}
                  disabled={trashReason.trim().length < 10}
                >
                  <Text style={[styles.trashSubmit, trashReason.trim().length < 10 && styles.trashSubmitDisabled]}>
                    Trash lead
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardAvoidingContainer>
        </Modal>

        <ClientWorkspaceModal
          visible={clientFormOpen}
          lead={lead}
          onClose={() => setClientFormOpen(false)}
          onSubmit={async (payload) => {
            if (!lead) return;
            const saved = await crmApi.registerClient(lead.id, payload);
            setLead((prev) => (prev ? { ...prev, ...saved } : prev));
            setClientFormOpen(false);
            loadLead({ force: true });
          }}
        />

        <DealModal
          visible={dealModalOpen}
          leadName={lead.name}
          onClose={() => setDealModalOpen(false)}
          onSubmit={handleCreateDeal}
        />
      </KeyboardAvoidingContainer>
    </SafeAreaView>
  );
}

const createStyles = (t: ThemeTokens) => ({
  flex: { flex: 1 },
  safeArea: {
    flex: 1,
    backgroundColor: t.bg,
  },
  centerContainer: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    padding: 24,
    backgroundColor: t.bg,
  },
  loadingText: {
    fontSize: 13,
    color: t.textMuted,
    marginTop: 12,
  },
  deniedTitle: {
    fontSize: 17,
    fontWeight: '700' as const,
    color: t.text,
  },
  topBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
    backgroundColor: t.card,
    gap: 8,
  },
  backBtn: {
    width: 40,
    height: 40,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: 12,
  },
  topBarTitleContainer: {
    flex: 1,
    minWidth: 0,
  },
  topBarTitle: {
    fontSize: 16,
    fontWeight: '700' as const,
    color: t.text,
  },
  topBarSubtitle: {
    fontSize: 12,
    color: t.textMuted,
    marginTop: 1,
  },
  trashIconBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: t.roseBg,
    borderWidth: 1,
    borderColor: t.roseBorder,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
  },
  stagePickerBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    backgroundColor: t.indigoBg,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
    maxWidth: 120,
  },
  stagePickerText: {
    fontSize: 12,
    fontWeight: '700' as const,
    color: t.primary,
  },
  tabBar: {
    flexDirection: 'row' as const,
    backgroundColor: t.card,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  tabItem: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 4,
    paddingVertical: 12,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabItemActive: {
    borderBottomColor: t.primary,
  },
  tabItemText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  tabItemTextActive: {
    color: t.primary,
    fontWeight: '700' as const,
  },
  bodyScroll: {
    flex: 1,
  },
  bodyContent: {
    padding: 16,
    paddingBottom: 24,
  },
  sectionContainer: {
    gap: 12,
  },
  infoCard: {
    backgroundColor: t.card,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: t.border,
    gap: 12,
  },
  cardHeader: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.text,
  },
  cardHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
  },
  inlineAction: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  inlineActionText: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.primary,
  },
  field: {
    gap: 2,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '500' as const,
    color: t.textMuted,
  },
  fieldValue: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: t.text,
  },
  addDealBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.indigoBg,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: t.indigoBorder,
  },
  addDealText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.primary,
  },
  dealLockedText: {
    fontSize: 12,
    lineHeight: 18,
    color: t.textMuted,
    backgroundColor: t.surfaceSunken,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  dealCardItem: {
    backgroundColor: t.card,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: t.border,
  },
  dealItemHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    marginBottom: 6,
    gap: 8,
  },
  dealItemTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.text,
  },
  dealItemValue: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.emerald,
  },
  dealItemMeta: {
    flexDirection: 'row' as const,
    gap: 6,
    alignItems: 'center' as const,
  },
  dealItemStage: {
    fontSize: 11,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  dealItemBilling: {
    fontSize: 11,
    color: t.textMuted,
  },
  dealPendingText: {
    fontSize: 10,
    fontWeight: '700' as const,
    color: t.amber,
    marginLeft: 'auto' as const,
  },
  emptyTabBox: {
    alignItems: 'center' as const,
    paddingVertical: 30,
    gap: 6,
    paddingHorizontal: 24,
  },
  emptyTabText: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: t.slate,
    textAlign: 'center' as const,
  },
  emptyTabHint: {
    fontSize: 12,
    color: t.textMuted,
    textAlign: 'center' as const,
    lineHeight: 17,
    maxWidth: 260,
  },
  noteComposer: {
    flexDirection: 'row' as const,
    backgroundColor: t.inputBg,
    borderRadius: 14,
    padding: 8,
    borderWidth: 1,
    borderColor: t.borderStrong,
    alignItems: 'flex-end' as const,
    gap: 8,
  },
  noteInput: {
    flex: 1,
    minHeight: 44,
    maxHeight: 90,
    fontSize: 14,
    color: t.text,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  notePostBtn: {
    backgroundColor: t.primarySolid,
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  disabledBtn: {
    opacity: 0.5,
  },
  activityFeed: {
    marginTop: 4,
    gap: 0,
  },
  activityItem: {
    flexDirection: 'row' as const,
    gap: 12,
    minHeight: 56,
  },
  timelineRail: {
    width: 12,
    alignItems: 'center' as const,
  },
  activityDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: t.primary,
    marginTop: 6,
  },
  timelineLine: {
    flex: 1,
    width: 2,
    backgroundColor: t.border,
    marginTop: 4,
    marginBottom: 0,
  },
  activityBody: {
    flex: 1,
    paddingBottom: 16,
  },
  activityHeaderRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    gap: 8,
    marginBottom: 2,
  },
  activityActor: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.text,
  },
  activityTime: {
    fontSize: 11,
    color: t.textMuted,
  },
  activityText: {
    fontSize: 13,
    color: t.slate,
    lineHeight: 18,
  },
  bottomBar: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 12 : 10,
    backgroundColor: t.card,
    borderTopWidth: 1,
    borderTopColor: t.border,
    gap: 8,
  },
  closedStatusPill: {
    maxWidth: 120,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: t.neutralBg,
    borderWidth: 1,
    borderColor: t.neutralBorder,
  },
  closedStatusText: {
    fontSize: 12,
    fontWeight: '700' as const,
    color: t.slate,
  },
  closedHint: {
    textAlign: 'center' as const,
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.textMuted,
    paddingVertical: 8,
  },
  reopenBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.primarySolid,
    paddingVertical: 14,
    borderRadius: 14,
  },
  markContactedBtn: {
    alignSelf: 'center' as const,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  markContactedText: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.slate,
  },
  primaryActions: {
    flexDirection: 'row' as const,
    gap: 8,
  },
  claimHeroBtn: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.amberSolid,
    paddingVertical: 14,
    borderRadius: 14,
  },
  whatsappHeroBtn: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.emeraldSolid,
    paddingVertical: 14,
    borderRadius: 14,
  },
  callHeroBtn: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.primarySolid,
    paddingVertical: 14,
    borderRadius: 14,
  },
  heroBtnText: {
    color: t.onPrimary,
    fontSize: 14,
    fontWeight: '700' as const,
  },
  meetingCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 12,
  },
  meetingCardActive: {
    backgroundColor: t.emeraldBg,
    borderColor: t.emeraldBorder,
  },
  meetingCardCanceled: {
    backgroundColor: t.roseBg,
    borderColor: t.roseBorder,
  },
  meetingCardHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    marginBottom: 8,
  },
  meetingStatusBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
  },
  meetingStatusBadgeActive: {
    backgroundColor: t.emeraldBg,
    borderColor: t.emeraldBorder,
  },
  meetingStatusBadgeCanceled: {
    backgroundColor: t.roseBg,
    borderColor: t.roseBorder,
  },
  meetingStatusText: {
    fontSize: 10,
    fontWeight: '800' as const,
    letterSpacing: 0.5,
  },
  meetingStatusActiveText: {
    color: t.emeraldText,
  },
  meetingStatusCanceledText: {
    color: t.roseText,
  },
  meetingTzText: {
    fontSize: 11,
    color: t.textMuted,
  },
  meetingTitleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    marginVertical: 4,
  },
  meetingTitleText: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: t.text,
  },
  meetingHostText: {
    fontSize: 12,
    color: t.textMuted,
    marginTop: 2,
  },
  meetingHostName: {
    fontWeight: '600' as const,
    color: t.slate,
  },
  joinCallBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    backgroundColor: t.emeraldSolid,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  joinCallBtnText: {
    color: t.onPrimary,
    fontSize: 12,
    fontWeight: '700' as const,
  },
  meetingTimeBanner: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    marginTop: 8,
    borderWidth: 1,
  },
  meetingTimeBannerActive: {
    backgroundColor: t.surface,
    borderColor: t.emeraldBorder,
  },
  meetingTimeBannerCanceled: {
    backgroundColor: t.surface,
    borderColor: t.roseBorder,
  },
  meetingTimeBannerText: {
    fontSize: 12,
    fontWeight: '600' as const,
    flex: 1,
  },
  meetingTimeBannerTextActive: {
    color: t.emeraldText,
  },
  meetingTimeBannerTextCanceled: {
    color: t.roseText,
  },
  cancellationBox: {
    marginTop: 8,
    padding: 10,
    borderRadius: 10,
    backgroundColor: t.roseBg,
    borderWidth: 1,
    borderColor: t.roseBorder,
  },
  cancellationText: {
    fontSize: 12,
    color: t.roseText,
  },
  bookingQaContainer: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: t.emeraldBorder,
    gap: 6,
  },
  bookingQaHeader: {
    fontSize: 10,
    fontWeight: '800' as const,
    letterSpacing: 0.6,
    color: t.emeraldText,
    marginBottom: 2,
  },
  bookingQaItem: {
    backgroundColor: t.surface,
    padding: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
  },
  bookingQaQuestion: {
    fontSize: 11,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  bookingQaAnswer: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.text,
    marginTop: 2,
  },
  formBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    alignSelf: 'flex-start' as const,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 12,
  },
  formBtnText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.text,
  },
  trashBackdrop: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'center' as const,
    padding: 24,
  },
  trashCard: {
    backgroundColor: t.surfaceElevated,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: t.borderStrong,
    gap: 10,
  },
  trashTitle: {
    fontSize: 16,
    fontWeight: '700' as const,
    color: t.text,
  },
  trashHint: {
    fontSize: 12,
    color: t.textMuted,
  },
  trashInput: {
    minHeight: 90,
    backgroundColor: t.inputBg,
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 10,
    padding: 10,
    color: t.text,
    textAlignVertical: 'top' as const,
  },
  trashActions: {
    flexDirection: 'row' as const,
    justifyContent: 'flex-end' as const,
    gap: 16,
  },
  trashCancel: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  trashSubmit: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.rose,
  },
  trashSubmitDisabled: {
    opacity: 0.4,
  },
});

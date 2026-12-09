import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Platform,
  RefreshControl,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../src/theme';
import { useAuth } from '../../src/context/AuthContext';
import { MenuButton } from '../../src/components/MenuButton';
import { canAccessCrm, canAssignCrmLeads } from '../../src/lib/roles';
import { followUpBucket } from '../../src/lib/followUpBuckets';
import { crmApi } from '../../src/lib/crmApi';
import type {
  CrmAssignee,
  CrmCounts,
  CrmDeal,
  CrmDealCreatePayload,
  CrmLead,
  CrmLeadCreatePayload,
  CrmPipelineStage,
  CrmTemplate,
} from '../../src/types/crm';
import { LeadCard } from '../../src/components/crm/LeadCard';
import { CreateLeadModal } from '../../src/components/crm/CreateLeadModal';
import { CallLogModal } from '../../src/components/crm/CallLogModal';
import { DealModal } from '../../src/components/crm/DealModal';
import { WonLeadPicker } from '../../src/components/crm/WonLeadPicker';
import { ClientWorkspaceModal } from '../../src/components/crm/ClientWorkspaceModal';
import {
  filterSummary,
  PipelineFilterSheet,
  type QuickFilter,
} from '../../src/components/crm/PipelineFilterSheet';
import { StageSheet } from '../../src/components/crm/StageSheet';
import { WhatsAppTemplateSheet } from '../../src/components/crm/WhatsAppTemplateSheet';
import { openWhatsApp } from '../../src/lib/whatsapp';
import { formatCrmStage, formatDealMoney } from '../../src/ui/format';
import { PipelineListSkeleton } from '../../src/ui/Skeleton';
import {
  CRM_SETTLE_MS,
  getCachedAssignees,
  getCachedCounts,
  getCachedDealsList,
  getCachedLeadsList,
  getCachedPipeline,
  isCrmCacheStale,
  setCachedAssignees,
  setCachedCounts,
  setCachedDealsList,
  setCachedLeadsList,
  setCachedPipeline,
  updateCachedLeadStage,
} from '../../src/lib/crmCache';

export default function PipelineScreen() {
  const router = useRouter();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user } = useAuth();
  const hasAccess = canAccessCrm(user);
  const canAssign = canAssignCrmLeads(user);

  const [activeTab, setActiveTab] = useState<'leads' | 'deals'>('leads');
  const [stages, setStages] = useState<CrmPipelineStage[]>([]);
  const [dealStages, setDealStages] = useState<CrmPipelineStage[]>([]);
  const [selectedStage, setSelectedStage] = useState<string>('all');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [deals, setDeals] = useState<CrmDeal[]>([]);
  const [counts, setCounts] = useState<CrmCounts | null>(null);
  const [assignees, setAssignees] = useState<CrmAssignee[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Modals state
  const [createLeadOpen, setCreateLeadOpen] = useState(false);
  const [wonPickerOpen, setWonPickerOpen] = useState(false);
  const [dealLead, setDealLead] = useState<CrmLead | null>(null);
  const [clientLead, setClientLead] = useState<CrmLead | null>(null);
  const [callLogLead, setCallLogLead] = useState<CrmLead | null>(null);
  const [stageSheetLead, setStageSheetLead] = useState<CrmLead | null>(null);
  const [waLead, setWaLead] = useState<CrmLead | null>(null);
  const [waTemplates, setWaTemplates] = useState<CrmTemplate[]>([]);
  const [waTemplatesLoading, setWaTemplatesLoading] = useState(false);
  const [updatingStageId, setUpdatingStageId] = useState<string | null>(null);
  const isUpdatingStageRef = useRef(false);
  const hasSettledOnce = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Debounce search input to avoid frame drops
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setDebouncedSearch(search);
    }, 250);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [search]);

  // Safety watchdog: ensure loading never gets permanently stuck
  useEffect(() => {
    if (!loading) return;
    const watchdog = setTimeout(() => {
      setLoading(false);
    }, 6000);
    return () => clearTimeout(watchdog);
  }, [loading]);

  const loadData = useCallback(async (opts?: { force?: boolean }) => {
    if (!hasAccess) return;
    setLoadError(null);

    // Cache-first retrieval on cold load
    if (!opts?.force) {
      const cachedPipe = getCachedPipeline();
      const cachedCounts = getCachedCounts();
      const cachedAssignees = getCachedAssignees();
      const cachedLeads = getCachedLeadsList('default');
      const cachedDeals = getCachedDealsList('default');

      if (cachedPipe && cachedLeads) {
        setStages(cachedPipe.data.stages);
        setDealStages(cachedPipe.data.dealStages);
        if (cachedCounts) setCounts(cachedCounts.data);
        if (cachedAssignees) setAssignees(cachedAssignees.data);
        setLeads(cachedLeads.data.items);
        if (cachedDeals) setDeals(cachedDeals.data.deals);
        setLoading(false);

        // Skip network if all primary caches are still fresh
        if (
          !isCrmCacheStale(cachedPipe) &&
          !isCrmCacheStale(cachedLeads) &&
          (!cachedCounts || !isCrmCacheStale(cachedCounts))
        ) {
          setRefreshing(false);
          return;
        }
      }
    }

    try {
      const [pipe, dealPipe, c, asg, leadsRes, dealsRes] = await Promise.all([
        crmApi.getPipeline().catch((e) => {
          console.warn('[crm] getPipeline error:', e?.message);
          return [];
        }),
        crmApi.getDealPipeline().catch(() => []),
        crmApi.getCounts().catch(() => null),
        crmApi.getAssignees().catch(() => []),
        crmApi.listLeads({ limit: 100, include_junk: true }).catch((e) => {
          setLoadError(e?.message || 'Could not load leads.');
          return { items: [], total: 0 };
        }),
        crmApi.listDeals({ limit: 100 }).catch(() => ({ deals: [], total_count: 0, total_value: 0 })),
      ]);

      setStages(pipe);
      setDealStages(dealPipe);
      setCounts(c);
      setAssignees(asg);
      setLeads(leadsRes.items || []);
      setDeals(dealsRes.deals || []);

      // Persist to cache
      setCachedPipeline({ stages: pipe, dealStages: dealPipe });
      if (c) setCachedCounts(c);
      setCachedAssignees(asg);
      setCachedLeadsList('default', { items: leadsRes.items || [], total: leadsRes.total || 0 });
      setCachedDealsList('default', {
        deals: dealsRes.deals || [],
        total_count: dealsRes.total_count || 0,
        total_value: dealsRes.total_value || 0,
      });
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load CRM data');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [hasAccess]);

  useEffect(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    const delay = hasSettledOnce.current ? CRM_SETTLE_MS : 0;
    hasSettledOnce.current = true;
    settleTimer.current = setTimeout(() => {
      void loadData();
    }, delay);
    return () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    };
  }, [loadData]);

  const handleRefresh = () => {
    setRefreshing(true);
    loadData({ force: true });
  };

  // Stage change with confirmation popup and optimistic update
  const handleOpenStageSheet = useCallback((lead: CrmLead) => {
    setStageSheetLead(lead);
  }, []);

  const handleSelectStageFromList = useCallback(
    (newStage: string, stageName?: string) => {
      if (!stageSheetLead || isUpdatingStageRef.current) return;
      if (newStage === stageSheetLead.stage) {
        setStageSheetLead(null);
        return;
      }
      const targetLead = stageSheetLead;
      const targetName = stageName || formatCrmStage(newStage);

      Alert.alert(
        'Change Stage',
        `Move ${targetLead.name} to ${targetName}?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Move Stage',
            onPress: async () => {
              isUpdatingStageRef.current = true;
              setUpdatingStageId(newStage);
              const previousStage = targetLead.stage;

              // 1. Optimistic UI update
              setLeads((prev) =>
                prev.map((l) => (l.id === targetLead.id ? { ...l, stage: newStage } : l))
              );
              updateCachedLeadStage(targetLead.id, newStage);
              setStageSheetLead(null);

              try {
                // 2. Persist to API
                const updated = await crmApi.updateLead(targetLead.id, { stage: newStage });
                setLeads((prev) =>
                  prev.map((l) => (l.id === targetLead.id ? { ...l, ...updated } : l))
                );
              } catch (err: any) {
                // 3. Rollback on failure
                setLeads((prev) =>
                  prev.map((l) => (l.id === targetLead.id ? { ...l, stage: previousStage } : l))
                );
                updateCachedLeadStage(targetLead.id, previousStage);
                Alert.alert(
                  'Update Failed',
                  err?.message || 'Could not update stage. Please try again.'
                );
              } finally {
                isUpdatingStageRef.current = false;
                setUpdatingStageId(null);
              }
            },
          },
        ]
      );
    },
    [stageSheetLead]
  );

  // Filtered Leads
  const filteredLeads = useMemo(() => {
    const q = debouncedSearch.toLowerCase().trim();
    return leads.filter((lead) => {
      // Search
      if (q) {
        const matchName = lead.name?.toLowerCase().includes(q);
        const matchCompany = lead.company?.toLowerCase().includes(q);
        const matchPhone = lead.phone_e164?.includes(q) || lead.phone_raw?.includes(q);
        if (!matchName && !matchCompany && !matchPhone) return false;
      }

      // Quick filter
      if (quickFilter === 'uncontacted') {
        if (lead.contacted || lead.whatsapp_opened_at || lead.outcome) return false;
      } else if (quickFilter !== 'all') {
        if (followUpBucket(lead) !== quickFilter) return false;
      }

      if (selectedStage === 'won') {
        if (lead.outcome !== 'won') return false;
      } else if (selectedStage === 'lost') {
        if (lead.outcome !== 'lost') return false;
      } else if (selectedStage === 'trash') {
        if (lead.outcome !== 'trashed' && lead.outcome !== 'disqualified') return false;
      } else if (selectedStage !== 'all' && lead.stage !== selectedStage) {
        return false;
      }

      return true;
    });
  }, [leads, debouncedSearch, quickFilter, selectedStage]);

  // Filtered Deals
  const filteredDeals = useMemo(() => {
    return deals.filter((deal) => {
      if (search.trim()) {
        const q = search.toLowerCase().trim();
        const matchTitle = deal.title?.toLowerCase().includes(q);
        const matchClient = deal.lead?.name?.toLowerCase().includes(q);
        if (!matchTitle && !matchClient) return false;
      }
      if (selectedStage !== 'all') {
        if (deal.stage !== selectedStage) return false;
      }
      return true;
    });
  }, [deals, search, selectedStage]);

  // WhatsApp Action Handler — uses default template text from API
  const handleWhatsApp = async (lead: CrmLead) => {
    if (!lead.phone_valid || !lead.phone_e164) {
      Alert.alert('Invalid Phone', 'This lead does not have a valid phone number.');
      return;
    }
    setWaLead(lead);
    if (waTemplates.length === 0) {
      setWaTemplatesLoading(true);
      try {
        setWaTemplates(await crmApi.listTemplates());
      } catch {
        setWaTemplates([]);
      } finally {
        setWaTemplatesLoading(false);
      }
    }
  };

  const handleWhatsAppSelect = async (templateId: string | null) => {
    const lead = waLead;
    setWaLead(null);
    if (!lead?.phone_e164) return;
    try {
      const res = await crmApi.logWhatsappOpened(lead.id, templateId || undefined);
      setLeads((prev) =>
        prev.map((item) => (item.id === lead.id ? { ...item, whatsapp_opened_at: new Date().toISOString() } : item))
      );
      await openWhatsApp({
        phoneE164: lead.phone_e164,
        waUrl: res.wa_url,
        text: res.rendered_text,
      });
    } catch (err: any) {
      Alert.alert('WhatsApp Error', err?.message || 'Could not initiate WhatsApp message.');
    }
  };

  // Phone Call Action Handler
  const handleCall = async (lead: CrmLead) => {
    if (!lead.phone_e164) {
      Alert.alert('No Phone', 'This lead does not have a valid phone number.');
      return;
    }

    const cleanPhone = lead.phone_e164.replace(/\D/g, '');
    const telUrl = `tel:+${cleanPhone}`;

    try {
      await Linking.openURL(telUrl);
      // Open Call Log sheet so when rep returns, they can record call notes
      setCallLogLead(lead);
    } catch (err: any) {
      Alert.alert('Call Error', err?.message || 'Could not open phone dialer.');
    }
  };

  // Log Call Outcome from sheet
  const handleSaveCallLog = async (outcome: string, note?: string) => {
    if (!callLogLead) return;
    try {
      const outcomeNote = `[Call: ${outcome.replace(/_/g, ' ')}] ${note || ''}`.trim();
      await crmApi.addNote(callLogLead.id, outcomeNote);
      if (outcome === 'connected') {
        await crmApi.markContacted(callLogLead.id);
        setLeads((prev) =>
          prev.map((l) => (l.id === callLogLead.id ? { ...l, contacted: true } : l))
        );
      }
      loadData();
    } catch (err: any) {
      Alert.alert('Log Error', err?.message || 'Could not save call log.');
    }
  };

  // Claim Lead
  const handleClaim = async (lead: CrmLead) => {
    try {
      const updated = await crmApi.claimLead(lead.id);
      setLeads((prev) => prev.map((l) => (l.id === lead.id ? updated : l)));
      Alert.alert('Lead Claimed!', `You are now the owner of ${lead.name}.`);
    } catch (err: any) {
      Alert.alert('Claim Failed', err?.message || 'Lead could not be claimed.');
    }
  };

  // Create Lead
  const handleCreateDeal = async (payload: CrmDealCreatePayload) => {
    if (!dealLead || dealLead.outcome !== 'won') {
      throw new Error('Mark the lead as won before creating a deal.');
    }
    await crmApi.createDeal(dealLead.id, payload);
    loadData({ force: true });
  };

  const handleCreateLead = async (payload: CrmLeadCreatePayload) => {
    const created = await crmApi.createLead(payload);
    setLeads((prev) => [created, ...prev]);
    loadData();
    router.push({ pathname: '/pipeline/lead/[id]', params: { id: created.id } });
  };

  if (!hasAccess) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <Ionicons name="lock-closed" size={48} color={theme.textMuted} />
        <Text style={styles.deniedTitle}>Access Restricted</Text>
        <Text style={styles.deniedSubtitle}>
          The Sales Pipeline is reserved for Sales Team, Admin, and Operations personnel only.
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
          <MenuButton />
          <View style={{ flex: 1 }}>
          <Text style={styles.screenTitle}>Sales Pipeline</Text>
          <Text style={styles.screenSubtitle}>
            {counts
              ? `${counts.incoming} incoming • ${counts.uncontacted} uncontacted`
              : 'Live Opportunities'}
          </Text>
          </View>
        </View>

        <View style={styles.topActions}>
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => setIsSearchOpen((prev) => !prev)}
          >
            <Ionicons
              name={isSearchOpen ? 'close' : 'search'}
              size={20}
              color={isSearchOpen ? theme.primary : theme.slate}
            />
          </TouchableOpacity>

          <TouchableOpacity style={styles.iconBtn} onPress={handleRefresh}>
            <Ionicons name="refresh" size={20} color={theme.slate} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Search Input Bar */}
      {isSearchOpen && (
        <View style={styles.searchBar}>
          <Ionicons name="search" size={16} color={theme.textMuted} style={{ marginRight: 8 }} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search leads, companies, phones..."
            placeholderTextColor={theme.textMuted}
            keyboardAppearance={theme.isDark ? 'dark' : 'light'}
            value={search}
            onChangeText={setSearch}
            autoFocus
          />
          {search ? (
            <TouchableOpacity onPress={() => setSearch('')}>
              <Ionicons name="close-circle" size={16} color={theme.textMuted} />
            </TouchableOpacity>
          ) : null}
        </View>
      )}

      {/* Error Alert Banner */}
      {loadError ? (
        <View style={styles.errorBanner}>
          <Ionicons name="alert-circle" size={16} color={theme.rose} />
          <Text style={styles.errorBannerText} numberOfLines={2}>
            {loadError}
          </Text>
          <TouchableOpacity onPress={handleRefresh} style={styles.retryBtn}>
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Main View Mode Selector (Leads vs. Deals) */}
      <View style={styles.viewModeContainer}>
        <TouchableOpacity
          style={[styles.viewModeBtn, activeTab === 'leads' ? styles.viewModeBtnActive : null]}
          onPress={() => {
            setActiveTab('leads');
            setSelectedStage('all');
          }}
        >
          <Ionicons
            name="people"
            size={16}
            color={activeTab === 'leads' ? theme.primary : theme.textMuted}
          />
          <Text
            style={[
              styles.viewModeText,
              activeTab === 'leads' ? styles.viewModeTextActive : null,
            ]}
          >
            Leads ({leads.length})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.viewModeBtn, activeTab === 'deals' ? styles.viewModeBtnActive : null]}
          onPress={() => {
            setActiveTab('deals');
            setSelectedStage('all');
          }}
        >
          <Ionicons
            name="briefcase"
            size={16}
            color={activeTab === 'deals' ? theme.primary : theme.textMuted}
          />
          <Text
            style={[
              styles.viewModeText,
              activeTab === 'deals' ? styles.viewModeTextActive : null,
            ]}
          >
            Deals ({deals.length})
          </Text>
        </TouchableOpacity>
      </View>

      {/* Filter bar */}
      <View style={styles.filterBar}>
        <TouchableOpacity
          style={[
            styles.filterBtn,
            (activeTab === 'leads' ? filterSummary(quickFilter, selectedStage) : selectedStage !== 'all')
              ? styles.filterBtnActive
              : null,
          ]}
          onPress={() => setFilterSheetOpen(true)}
        >
          <Ionicons
            name="options-outline"
            size={16}
            color={
              (activeTab === 'leads' && filterSummary(quickFilter, selectedStage)) ||
              selectedStage !== 'all'
                ? theme.primary
                : theme.textMuted
            }
          />
          <Text
            style={[
              styles.filterBtnText,
              ((activeTab === 'leads' && filterSummary(quickFilter, selectedStage)) ||
                selectedStage !== 'all') &&
                styles.filterBtnTextActive,
            ]}
            numberOfLines={1}
          >
            {activeTab === 'leads'
              ? filterSummary(quickFilter, selectedStage) || 'Filter'
              : selectedStage !== 'all'
                ? `Stage · ${formatCrmStage(selectedStage)}`
                : 'Filter'}
          </Text>
        </TouchableOpacity>

        {((activeTab === 'leads' && (quickFilter !== 'all' || selectedStage !== 'all')) ||
          (activeTab === 'deals' && selectedStage !== 'all')) && (
          <TouchableOpacity
            onPress={() => {
              setQuickFilter('all');
              setSelectedStage('all');
            }}
            hitSlop={8}
          >
            <Text style={styles.clearFilterText}>Clear</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Content Feed */}
      {loading ? (
        <PipelineListSkeleton cardRows={5} />
      ) : activeTab === 'leads' ? (
        <FlatList
          data={filteredLeads}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.feedContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={8}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={Platform.OS === 'android'}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={theme.primary}
              colors={[theme.primarySolid]}
            />
          }
          renderItem={({ item }) => (
            <LeadCard
              lead={item}
              onPress={() =>
                router.push({ pathname: '/pipeline/lead/[id]', params: { id: item.id } })
              }
              onWhatsApp={handleWhatsApp}
              onCall={handleCall}
              onClaim={handleClaim}
              onChangeStage={handleOpenStageSheet}
            />
          )}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              {debouncedSearch.trim() ? (
                <>
                  <Ionicons name="search-outline" size={44} color={theme.textMuted} />
                  <Text style={styles.emptyTitle}>No matching leads</Text>
                  <Text style={styles.emptySubtitle}>
                    No leads found matching "{debouncedSearch.trim()}". Check spelling or try clearing search.
                  </Text>
                  <TouchableOpacity style={styles.emptyBtn} onPress={() => setSearch('')}>
                    <Text style={styles.emptyBtnText}>Clear search</Text>
                  </TouchableOpacity>
                </>
              ) : selectedStage !== 'all' ? (
                <>
                  <Ionicons name="filter-outline" size={44} color={theme.textMuted} />
                  <Text style={styles.emptyTitle}>No leads in this stage</Text>
                  <Text style={styles.emptySubtitle}>
                    There are currently no active leads in the "{formatCrmStage(selectedStage)}" stage.
                  </Text>
                  <TouchableOpacity style={styles.emptyBtn} onPress={() => setSelectedStage('all')}>
                    <Text style={styles.emptyBtnText}>Show all stages</Text>
                  </TouchableOpacity>
                </>
              ) : quickFilter !== 'all' ? (
                <>
                  <Ionicons name="funnel-outline" size={44} color={theme.textMuted} />
                  <Text style={styles.emptyTitle}>No {quickFilter} leads</Text>
                  <Text style={styles.emptySubtitle}>
                    No leads currently match the "{quickFilter}" quick filter.
                  </Text>
                  <TouchableOpacity style={styles.emptyBtn} onPress={() => setQuickFilter('all')}>
                    <Text style={styles.emptyBtnText}>Show all leads</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <Ionicons name="folder-open-outline" size={48} color={theme.textMuted} />
                  <Text style={styles.emptyTitle}>No leads in pipeline</Text>
                  <Text style={styles.emptySubtitle}>
                    Get started by adding your first lead to begin tracking opportunities.
                  </Text>
                  <TouchableOpacity
                    style={styles.emptyBtnPrimary}
                    onPress={() => setCreateLeadOpen(true)}
                  >
                    <Ionicons name="add" size={16} color={theme.onPrimary} />
                    <Text style={styles.emptyBtnPrimaryText}>Create lead</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          }
        />
      ) : (
        <FlatList
          data={filteredDeals}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.feedContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={8}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={Platform.OS === 'android'}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={theme.primary}
              colors={[theme.primarySolid]}
            />
          }
          renderItem={({ item }) => (
            <View style={styles.dealCard}>
              <View style={styles.dealCardHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.dealTitle}>{item.title}</Text>
                  {item.lead?.name ? (
                    <Text style={styles.dealClient}>Client: {item.lead.name}</Text>
                  ) : null}
                </View>
                <View style={styles.dealValueBadge}>
                  <Text style={styles.dealValueText}>
                    {formatDealMoney(item.value, item.currency)}
                  </Text>
                </View>
              </View>

              <View style={styles.dealMetaRow}>
                <View style={styles.dealStageTag}>
                  <Text style={styles.dealStageText}>{item.stage?.replace(/_/g, ' ')}</Text>
                </View>
                <Text style={styles.dealBillingTag}>
                  {item.billing_type === 'retainer' ? 'Retainer' : 'Project'}
                </Text>
                {item.approval_status === 'pending_operations' ? (
                  <View style={styles.pendingApprovalTag}>
                    <Text style={styles.pendingApprovalText}>Pending Approval</Text>
                  </View>
                ) : null}
              </View>
            </View>
          )}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Ionicons name="briefcase-outline" size={48} color={theme.textMuted} />
              <Text style={styles.emptyTitle}>No commercial deals</Text>
              <Text style={styles.emptySubtitle}>
                Deals can only be created for leads that have been marked won.
              </Text>
            </View>
          }
        />
      )}

      {canAssign ? (
      <TouchableOpacity
        style={styles.fab}
        activeOpacity={0.85}
        onPress={() => {
          if (activeTab === 'deals') setWonPickerOpen(true);
          else setCreateLeadOpen(true);
        }}
      >
        <Ionicons name="add" size={24} color={theme.onPrimary} />
        <Text style={styles.fabText}>{activeTab === 'deals' ? 'New deal' : 'New Lead'}</Text>
      </TouchableOpacity>
      ) : null}

      {/* Modals */}
      <PipelineFilterSheet
        visible={filterSheetOpen}
        mode={activeTab}
        stages={activeTab === 'leads' ? stages : dealStages}
        quickFilter={quickFilter}
        selectedStage={selectedStage}
        onClose={() => setFilterSheetOpen(false)}
        onChangeQuickFilter={setQuickFilter}
        onChangeStage={setSelectedStage}
        onClear={() => {
          setQuickFilter('all');
          setSelectedStage('all');
        }}
      />

      <CreateLeadModal
        visible={createLeadOpen}
        assignees={assignees}
        canAssign={canAssign}
        onClose={() => setCreateLeadOpen(false)}
        onSubmit={handleCreateLead}
      />

      <WonLeadPicker
        visible={wonPickerOpen}
        onClose={() => setWonPickerOpen(false)}
        onSelect={(lead) => {
          if (lead.outcome !== 'won') return;
          setWonPickerOpen(false);
          setDealLead(lead);
        }}
      />

      <ClientWorkspaceModal
        visible={Boolean(clientLead)}
        lead={clientLead}
        onClose={() => setClientLead(null)}
        onSubmit={async (payload) => {
          if (!clientLead) return;
          await crmApi.registerClient(clientLead.id, payload);
          setClientLead(null);
          loadData({ force: true });
        }}
      />

      <DealModal
        visible={Boolean(dealLead)}
        leadName={dealLead ? [dealLead.name, dealLead.company].filter(Boolean).join(' · ') : undefined}
        onClose={() => setDealLead(null)}
        onSubmit={handleCreateDeal}
      />

      <WhatsAppTemplateSheet
        visible={Boolean(waLead)}
        templates={waTemplates}
        loading={waTemplatesLoading}
        leadName={waLead?.name}
        onClose={() => setWaLead(null)}
        onSelect={(templateId) => void handleWhatsAppSelect(templateId)}
      />

      <CallLogModal
        visible={Boolean(callLogLead)}
        lead={callLogLead}
        onClose={() => setCallLogLead(null)}
        onLogOutcome={handleSaveCallLog}
      />

      <StageSheet
        visible={Boolean(stageSheetLead)}
        stages={stages}
        currentStage={stageSheetLead?.stage}
        outcome={stageSheetLead?.outcome}
        leadName={stageSheetLead?.name}
        updatingStageId={updatingStageId}
        onClose={() => {
          if (!updatingStageId) setStageSheetLead(null);
        }}
        onSelectStage={handleSelectStageFromList}
        onMarkWon={() => {
          if (!stageSheetLead) return;
          const target = stageSheetLead;
          setStageSheetLead(null);
          if (target.converted_workspace_id) {
            Alert.alert('Already a client', `${target.name} already has a workspace.`);
            return;
          }
          setClientLead(target);
        }}
        onMarkLost={() => {
          if (!stageSheetLead) return;
          const target = stageSheetLead;
          setStageSheetLead(null);
          router.push({ pathname: '/pipeline/lead/[id]', params: { id: target.id } });
        }}
      />
    </SafeAreaView>
  );
}

const createStyles = (t: ThemeTokens) => ({
  safeArea: {
    flex: 1,
    backgroundColor: t.bg,
  },
  topBar: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 18,
    paddingTop: 8,
    paddingBottom: 10,
  },
  screenTitle: {
    fontSize: 22,
    fontWeight: '800' as const,
    color: t.text,
    letterSpacing: -0.5,
  },
  screenSubtitle: {
    fontSize: 12,
    color: t.textMuted,
    fontWeight: '500' as const,
    marginTop: 2,
  },
  topActions: {
    flexDirection: 'row' as const,
    gap: 8,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  searchBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: t.inputBg,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.borderStrong,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: t.text,
  },
  viewModeContainer: {
    flexDirection: 'row' as const,
    marginHorizontal: 16,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 14,
    padding: 3,
    marginBottom: 8,
  },
  viewModeBtn: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    paddingVertical: 7,
    borderRadius: 11,
  },
  viewModeBtnActive: {
    backgroundColor: t.card,
    shadowColor: t.shadowColor,
    shadowOpacity: t.isDark ? 0.25 : 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  viewModeText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  viewModeTextActive: {
    color: t.primary,
    fontWeight: '700' as const,
  },
  filterBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  filterBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    maxWidth: '80%' as const,
  },
  filterBtnActive: {
    backgroundColor: t.indigoBg,
    borderColor: t.indigoBorder,
  },
  filterBtnText: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  filterBtnTextActive: {
    color: t.primary,
  },
  clearFilterText: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.primary,
  },
  feedContent: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 140,
  },
  centerContainer: {
    flex: 1,
    backgroundColor: t.bg,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    padding: 24,
  },
  loadingText: {
    fontSize: 13,
    color: t.textMuted,
    marginTop: 10,
    fontWeight: '500' as const,
  },
  deniedTitle: {
    fontSize: 18,
    fontWeight: '800' as const,
    color: t.text,
    marginTop: 16,
  },
  deniedSubtitle: {
    fontSize: 13,
    color: t.textMuted,
    textAlign: 'center' as const,
    marginTop: 8,
    lineHeight: 18,
  },
  emptyContainer: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingVertical: 50,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: t.text,
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 12,
    color: t.textMuted,
    textAlign: 'center' as const,
    marginTop: 6,
    maxWidth: 280,
    lineHeight: 18,
  },
  emptyBtn: {
    marginTop: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: t.indigoBg,
    borderWidth: 1,
    borderColor: t.indigoBorder,
  },
  emptyBtnText: {
    fontSize: 12,
    fontWeight: '700' as const,
    color: t.primary,
  },
  emptyBtnPrimary: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: t.primarySolid,
  },
  emptyBtnPrimaryText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.onPrimary,
  },
  fab: {
    position: 'absolute' as const,
    right: 20,
    bottom: Platform.OS === 'ios' ? 96 : 86,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    backgroundColor: t.primarySolid,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 30,
    shadowColor: t.shadowColor,
    elevation: 6,
  },
  fabText: {
    color: t.onPrimary,
    fontSize: 14,
    fontWeight: '700' as const,
  },
  dealCard: {
    backgroundColor: t.card,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: t.border,
  },
  dealCardHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'flex-start' as const,
    marginBottom: 10,
  },
  dealTitle: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: t.text,
  },
  dealClient: {
    fontSize: 12,
    color: t.textMuted,
    marginTop: 2,
  },
  dealValueBadge: {
    backgroundColor: t.emeraldBg,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  dealValueText: {
    fontSize: 12,
    fontWeight: '800' as const,
    color: t.emerald,
  },
  dealMetaRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: t.borderSubtle,
    paddingTop: 8,
  },
  dealStageTag: {
    backgroundColor: t.surfaceSunken,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  dealStageText: {
    fontSize: 10,
    fontWeight: '700' as const,
    color: t.slate,
    textTransform: 'capitalize' as const,
  },
  dealBillingTag: {
    fontSize: 11,
    color: t.textMuted,
    fontWeight: '500' as const,
  },
  pendingApprovalTag: {
    backgroundColor: t.amberBg,
    borderWidth: 1,
    borderColor: t.amberBorder,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    marginLeft: 'auto' as const,
  },
  pendingApprovalText: {
    fontSize: 10,
    fontWeight: '800' as const,
    color: t.amberText,
  },
  errorBanner: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    backgroundColor: t.roseBg,
    borderWidth: 1,
    borderColor: t.roseBorder,
    borderRadius: 12,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 11,
    color: t.roseText,
    fontWeight: '600' as const,
  },
  retryBtn: {
    backgroundColor: t.roseSolid,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  retryText: {
    fontSize: 11,
    color: t.onPrimary,
    fontWeight: '700' as const,
  },
});

import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../../src/lib/api';
import { useAuth } from '../../src/context/AuthContext';
import { LogWorkModal } from '../../src/components/daily-log/LogWorkModal';
import { loadCalendarOffDays } from '../../src/lib/companyCalendar';
import { canMutateDailyLogEntry } from '../../src/lib/logWindow';
import {
  DailyLogEntry,
  buildEntriesQuery,
  deliverableLabel,
  formatHoursShort,
  isUploadPath,
  splitDeliverables,
  taskStatusTone,
} from '../../src/lib/dailyLog';
import {
  findCachedEntryById,
  getCachedEntries,
  isCacheStale,
  setCachedEntries,
} from '../../src/lib/dailyLogCache';
import { toSafeHttpsUrl } from '../../src/lib/safeUrl';
import { type ThemeTokens, useTheme, useThemedStyles } from '../../src/theme';
import { Avatar } from '../../src/ui/Avatar';
import { DailyLogDetailSkeleton } from '../../src/ui/Skeleton';
import { TaskHtmlText } from '../../src/ui/TaskHtmlText';
import { formatDisplayDate, prettyRole } from '../../src/ui/format';

function themedStatusBadge(status: string | null | undefined, theme: ThemeTokens) {
  const tone = taskStatusTone(status);
  const key = String(status || '').trim().toLowerCase();
  if (key.includes('complete') || key === 'done') {
    return { label: tone.label, bg: theme.emeraldBg, fg: theme.emerald };
  }
  if (key.includes('block')) {
    return { label: tone.label, bg: theme.roseBg, fg: theme.rose };
  }
  if (key.includes('incomplete') || key.includes('progress') || key.includes('pending')) {
    return { label: tone.label, bg: theme.amberBg, fg: theme.amber };
  }
  return { label: tone.label, bg: theme.neutralBg, fg: theme.textMuted };
}

function Field({
  label,
  value,
  styles,
}: {
  label: string;
  value?: string | null;
  styles: ReturnType<typeof useThemedStyles<ReturnType<typeof createStyles>>>;
}) {
  const display = String(value || '').trim();
  if (!display) return null;
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text style={styles.fieldValue}>{display}</Text>
    </View>
  );
}

export default function DailyLogDetailScreen() {
  const params = useLocalSearchParams<{ id?: string; date?: string; userId?: string }>();
  const navigation = useNavigation();
  const router = useRouter();
  const { user } = useAuth();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const entryId = typeof params.id === 'string' ? params.id : '';
  const date =
    typeof params.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : '';
  const userId = typeof params.userId === 'string' ? params.userId : '';

  const initialCached = entryId ? findCachedEntryById(entryId) : null;
  const [entry, setEntry] = useState<DailyLogEntry | null>(initialCached);
  const [loading, setLoading] = useState(!initialCached);
  const [error, setError] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [holidays, setHolidays] = useState<Set<string>>(new Set());
  const [workingSaturdays, setWorkingSaturdays] = useState<Set<string>>(new Set());
  const didBlurRef = useRef(false);
  const reqIdRef = useRef(0);
  const hadCacheOnMount = useRef(Boolean(initialCached));
  const canMutate = canMutateDailyLogEntry(entry, user, holidays, workingSaturdays);

  const load = useCallback(
    async (opts: { soft?: boolean; force?: boolean } = {}) => {
      const { soft = false, force = false } = opts;
      if (!entryId || !date) {
        setEntry(null);
        setError('Missing log reference');
        setLoading(false);
        return;
      }

      const fromCache = findCachedEntryById(entryId);
      if (fromCache && !force) {
        setEntry(fromCache);
        setLoading(false);
        setError('');
      }

      const dayCached = getCachedEntries(date, date, userId, '');
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

      if (fromCache && !force && !isCacheStale(dayCached, date, date, today) && soft) {
        return;
      }

      if (!fromCache && !soft) setLoading(true);
      setError('');
      const reqId = ++reqIdRef.current;

      try {
        const query = buildEntriesQuery({
          startDate: date,
          endDate: date,
          userId: userId || undefined,
          limit: 500,
        });
        const data = await api<DailyLogEntry[]>(`/daily-log/entries${query}`);
        if (reqId !== reqIdRef.current) return;
        const list = Array.isArray(data) ? data : [];
        setCachedEntries(date, date, userId, '', list);
        const found = list.find((item) => item.id === entryId) || null;
        setEntry(found);
        if (!found) setError('Log not found');
      } catch (err: any) {
        if (reqId !== reqIdRef.current) return;
        if (!fromCache) {
          setEntry(null);
          setError(err?.message || 'Failed to load task detail');
        }
      } finally {
        if (reqId === reqIdRef.current) setLoading(false);
      }
    },
    [entryId, date, userId],
  );

  useFocusEffect(
    useCallback(() => {
      const year = new Date().getFullYear();
      void loadCalendarOffDays(year).then((days) => {
        setHolidays(days.holidays);
        setWorkingSaturdays(days.workingSaturdays);
      });
      if (!didBlurRef.current) {
        void load({ soft: hadCacheOnMount.current });
        return () => {
          didBlurRef.current = true;
        };
      }
      void load({ soft: true });
      return () => {
        didBlurRef.current = true;
      };
    }, [load]),
  );

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: canMutate
        ? () => (
            <Pressable onPress={() => setEditOpen(true)} hitSlop={8} style={{ paddingHorizontal: 4 }}>
              <Text style={{ color: theme.primary, fontWeight: '600' }}>Edit</Text>
            </Pressable>
          )
        : undefined,
    });
  }, [navigation, canMutate, theme.primary]);

  if (loading && !entry) {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}>
        <DailyLogDetailSkeleton />
      </SafeAreaView>
    );
  }

  if (!entry) {
    return (
      <SafeAreaView style={[styles.safe, styles.center]} edges={['bottom']}>
        <View style={styles.emptyBox}>
          <Ionicons name="document-outline" size={28} color={theme.textMuted} />
          <Text style={styles.emptyText}>{error || 'Log not found'}</Text>
          <Pressable style={styles.retryBtn} onPress={() => void load({ force: true })}>
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const tone = themedStatusBadge(entry.task_status, theme);
  const taskSerial =
    entry.task_serial ||
    (entry.task_id
      ? entry.task_id.startsWith('t_')
        ? entry.task_id
        : `T-${entry.task_id.slice(-4)}`
      : null);
  const deliverables = splitDeliverables(entry.deliverables);
  const customFields = entry.custom_fields
    ? Object.entries(entry.custom_fields).filter(([, v]) => String(v ?? '').trim())
    : [];

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.heroCard}>
          <View style={styles.heroTop}>
            <Avatar name={entry.resource_name} size={42} />
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={styles.heroName}>{entry.resource_name}</Text>
              <Text style={styles.heroMeta}>
                {entry.department || 'General'}
                {entry.role ? ` · ${prettyRole(entry.role)}` : ''}
              </Text>
            </View>
            <View style={[styles.statusBadge, { backgroundColor: tone.bg }]}>
              <Text style={[styles.statusText, { color: tone.fg }]}>{tone.label}</Text>
            </View>
          </View>

          {taskSerial ? (
            <Pressable
              disabled={!entry.task_id}
              onPress={() => entry.task_id && router.push(`/tasks/${entry.task_id}`)}
              style={styles.taskSerialBadge}
            >
              <Ionicons name="briefcase-outline" size={13} color={theme.primary} />
              <Text style={styles.taskSerialText}>{taskSerial}</Text>
              {entry.task_id ? (
                <Ionicons name="chevron-forward" size={12} color={theme.primary} />
              ) : null}
            </Pressable>
          ) : null}

          <TaskHtmlText html={entry.task_description || 'Untitled task'} style={styles.taskTitle} />
          <View style={styles.metaRow}>
            <View style={styles.metaChip}>
              <Ionicons name="calendar-outline" size={13} color={theme.primary} />
              <Text style={styles.metaChipText}>{formatDisplayDate(entry.date)}</Text>
            </View>
            <View style={styles.metaChip}>
              <Ionicons name="time-outline" size={13} color={theme.primary} />
              <Text style={styles.metaChipText}>{formatHoursShort(entry.hours_utilized)}</Text>
            </View>
          </View>
        </View>

        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Details</Text>
          {taskSerial ? (
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>Task Manager Task</Text>
              {entry.task_id ? (
                <Pressable
                  onPress={() => router.push(`/tasks/${entry.task_id}`)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}
                >
                  <Text style={[styles.fieldValue, { color: theme.primary, fontWeight: '700' }]}>
                    {taskSerial}
                  </Text>
                  <Ionicons name="open-outline" size={13} color={theme.primary} />
                </Pressable>
              ) : (
                <Text style={styles.fieldValue}>{taskSerial}</Text>
              )}
            </View>
          ) : null}
          <Field styles={styles} label="Client / Project" value={entry.client_project || 'Internal agency work'} />
          <Field styles={styles} label="Task type" value={entry.task_type} />
          <Field styles={styles} label="Status in Daily Log" value={tone.label} />
          <Field styles={styles} label="Hours utilized" value={formatHoursShort(entry.hours_utilized)} />
          {entry.start_time || entry.end_time ? (
            <Field
              styles={styles}
              label="Time range"
              value={`${entry.start_time || '—'} – ${entry.end_time || '—'}`}
            />
          ) : null}
          <Field styles={styles} label="Revisions done" value={entry.revisions_done} />
          <Field styles={styles} label="Remarks" value={entry.remarks} />
          <Field styles={styles} label="Variance reason" value={entry.variance_reason} />
        </View>

        {customFields.length > 0 ? (
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>Custom fields</Text>
            {customFields.map(([key, value]) => (
              <Field styles={styles} key={key} label={key} value={String(value)} />
            ))}
          </View>
        ) : null}

        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Deliverables</Text>
          {deliverables.length === 0 ? (
            <Text style={styles.emptyInline}>No deliverables attached</Text>
          ) : (
            deliverables.map((item, index) => {
              const safeHttps = toSafeHttpsUrl(item);
              const upload = isUploadPath(item);
              const label = deliverableLabel(item);
              if (safeHttps) {
                return (
                  <Pressable
                    key={`${item}-${index}`}
                    style={styles.deliverableRow}
                    onPress={() => Linking.openURL(safeHttps)}
                  >
                    <Ionicons name="link-outline" size={16} color={theme.primary} />
                    <Text style={styles.deliverableLink} numberOfLines={2}>
                      {label}
                    </Text>
                    <Ionicons name="open-outline" size={14} color={theme.textMuted} />
                  </Pressable>
                );
              }
              return (
                <View key={`${item}-${index}`} style={styles.deliverableRow}>
                  <Ionicons
                    name={upload ? 'document-attach-outline' : 'attach-outline'}
                    size={16}
                    color={theme.slate}
                  />
                  <Text style={styles.deliverableFile} numberOfLines={2}>
                    {label}
                  </Text>
                  {upload ? <Text style={styles.fileChip}>File</Text> : null}
                </View>
              );
            })
          )}
        </View>
      </ScrollView>
      <LogWorkModal
        visible={editOpen}
        entry={entry}
        initialDate={entry.date}
        onClose={() => setEditOpen(false)}
        onSaved={(saved) => {
          setEntry(saved);
          setEditOpen(false);
        }}
        onDeleted={() => {
          setEditOpen(false);
          router.back();
        }}
      />
    </SafeAreaView>
  );
}

const createStyles = (t: ThemeTokens) => ({
  safe: { flex: 1, backgroundColor: t.bg },
  center: { alignItems: 'center' as const, justifyContent: 'center' as const },
  scroll: { padding: 16, paddingBottom: 40 },
  emptyBox: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingVertical: 40,
    paddingHorizontal: 24,
    backgroundColor: t.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: t.border,
    marginHorizontal: 20,
  },
  emptyText: { marginTop: 8, fontSize: 13, color: t.textMuted, textAlign: 'center' as const },
  retryBtn: {
    marginTop: 12,
    backgroundColor: t.primarySolid,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  retryText: { color: t.onPrimary, fontWeight: '600' as const, fontSize: 12 },
  heroCard: {
    backgroundColor: t.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: t.border,
    padding: 14,
    marginBottom: 12,
  },
  heroTop: { flexDirection: 'row' as const, alignItems: 'center' as const, marginBottom: 12 },
  heroName: { fontSize: 15, fontWeight: '600' as const, color: t.text },
  heroMeta: { marginTop: 2, fontSize: 12, color: t.textMuted },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  statusText: { fontSize: 10.5, fontWeight: '600' as const },
  taskSerialBadge: {
    alignSelf: 'flex-start' as const,
    backgroundColor: t.indigoBg,
    borderWidth: t.isDark ? 1 : 0,
    borderColor: t.indigoBorder,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    marginBottom: 8,
  },
  taskSerialText: {
    color: t.primary,
    fontSize: 12,
    fontWeight: '800' as const,
  },
  taskTitle: { fontSize: 16, fontWeight: '400' as const, color: t.text, lineHeight: 24 },
  metaRow: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, marginTop: 12 },
  metaChip: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    backgroundColor: t.indigoBg,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  metaChipText: { fontSize: 12, fontWeight: '500' as const, color: t.primary },
  sectionCard: {
    backgroundColor: t.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: t.border,
    padding: 14,
    marginBottom: 12,
  },
  sectionTitle: { fontSize: 14, fontWeight: '600' as const, color: t.text, marginBottom: 10 },
  field: { marginBottom: 12 },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '600' as const,
    color: t.textMuted,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.3,
    marginBottom: 4,
  },
  fieldValue: { fontSize: 14, fontWeight: '400' as const, color: t.text, lineHeight: 20 },
  emptyInline: { fontSize: 13, color: t.textMuted },
  deliverableRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: t.border,
  },
  deliverableLink: { flex: 1, fontSize: 13, fontWeight: '700' as const, color: t.primary },
  deliverableFile: { flex: 1, fontSize: 13, fontWeight: '600' as const, color: t.text },
  fileChip: {
    fontSize: 10,
    fontWeight: '800' as const,
    color: t.textMuted,
    backgroundColor: t.neutralBg,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
});

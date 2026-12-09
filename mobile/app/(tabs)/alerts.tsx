import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../../src/lib/api';
import { useInbox } from '../../src/context/InboxContext';
import { useAuth } from '../../src/context/AuthContext';
import { canBroadcast as roleCanBroadcast } from '../../src/lib/roles';
import { MenuButton } from '../../src/components/MenuButton';
import { type ThemeTokens, useTheme, useThemedStyles } from '../../src/theme';
import { isMissedAlert, relativeTime } from '../../src/ui/format';
import { getClearedNotificationsCutoff, setClearedNotificationsCutoff } from '../../src/lib/secure';

type Item = {
  id: string;
  title: string;
  body: string;
  kind: string;
  sender_id?: string;
  sender_name?: string;
  sender_role?: string;
  created_at?: string;
  read?: boolean;
};

function getNotificationMeta(n: Item, theme: ThemeTokens) {
  const key = String(n.kind || 'custom').toLowerCase();
  if (key.startsWith('leave_')) {
    return {
      label: key === 'leave_lead_requested' ? 'Team Approval' : 'Leave Request',
      sender: n.sender_name || 'Leave Requests',
      icon: 'calendar-outline' as const,
      color: theme.primary,
      bg: theme.indigoBg,
    };
  }
  if (key === 'late_checkin' || key === 'employee_late') {
    return {
      label: 'Late',
      sender: 'Attendance System',
      icon: 'time-outline' as const,
      color: theme.rose,
      bg: theme.roseBg,
    };
  }
  if (key === 'attendance_check_in' || key === 'attendance_check_out' || key.includes('attendance_check')) {
    return {
      label: 'Attendance',
      sender: 'Attendance System',
      icon: 'checkmark-circle-outline' as const,
      color: theme.primary,
      bg: theme.indigoBg,
    };
  }
  if (key.includes('missed')) {
    return {
      label: 'Missed Punch',
      sender: 'Attendance System',
      icon: 'warning-outline' as const,
      color: theme.rose,
      bg: theme.roseBg,
    };
  }
  if (key.includes('daily_log') || key.includes('log_reminder')) {
    return {
      label: 'Daily Log',
      sender: 'Daily Log Reminder',
      icon: 'document-text-outline' as const,
      color: theme.primary,
      bg: theme.indigoBg,
    };
  }
  if (key.includes('pre_shift') || key.includes('shift') || key.includes('checkout') || key.includes('reminder')) {
    return {
      label: 'Reminder',
      sender: 'Automated Reminder',
      icon: 'alarm-outline' as const,
      color: theme.amber,
      bg: theme.amberBg,
    };
  }

  if (key === 'crm_lead' || key.includes('crm')) {
    return {
      label: 'Sales Pipeline',
      sender: 'Sales Lead Alert',
      icon: 'funnel-outline' as const,
      color: theme.emerald,
      bg: theme.emeraldBg,
    };
  }

  const rawRole = (n.sender_role || 'admin').toLowerCase();
  let roleLabel = 'Admin';
  if (rawRole === 'hr') roleLabel = 'HR';
  else if (rawRole === 'operations') roleLabel = 'Operations';
  else if (rawRole === 'admin' || rawRole === 'super_admin') roleLabel = 'Admin';
  else roleLabel = rawRole.charAt(0).toUpperCase() + rawRole.slice(1);

  return {
    label: 'Announcement',
    sender: `From ${roleLabel}`,
    icon: 'megaphone-outline' as const,
    color: theme.primary,
    bg: theme.indigoBg,
  };
}

export default function AlertsScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const { markAllRead, refreshUnread, rows, rowsKey } = useInbox();
  const [cutoff, setCutoff] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);

  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [bTitle, setBTitle] = useState('');
  const [bBody, setBBody] = useState('');
  const [sendingBroadcast, setSendingBroadcast] = useState(false);
  const [broadcastMessage, setBroadcastMessage] = useState('');

  const canBroadcast = roleCanBroadcast(user);

  const items = useMemo(() => {
    if (cutoff === undefined || !user || rowsKey !== `${user.id}:${user.company_id || ''}`) return [];
    return (rows as Item[]).filter((n) => !cutoff || !n.created_at || n.created_at > cutoff);
  }, [rows, rowsKey, user, cutoff]);

  const load = useCallback(async (spin = false) => {
    if (spin) setLoading(true);
    try {
      const [, savedCutoff] = await Promise.all([refreshUnread(), getClearedNotificationsCutoff()]);
      setCutoff(savedCutoff);
    } catch {
      /* ignore */
    } finally {
      if (spin) setLoading(false);
    }
  }, [refreshUnread]);

  const handleClearAll = async () => {
    if (items.length === 0) return;
    setClearing(true);
    const nowIso = new Date().toISOString();
    try {
      await setClearedNotificationsCutoff(nowIso);
      await api('/mobile/notifications/clear-all', { method: 'DELETE' });
    } catch {
      try {
        await markAllRead();
      } catch {
        /* ignore */
      }
    } finally {
      setCutoff(nowIso);
      await refreshUnread();
      setClearing(false);
    }
  };

  const handleSendBroadcast = async () => {
    if (!bTitle.trim() || !bBody.trim()) return;
    setSendingBroadcast(true);
    setBroadcastMessage('');
    try {
      await api('/mobile/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          title: bTitle.trim(),
          body: bBody.trim(),
        }),
      });
      setBTitle('');
      setBBody('');
      setBroadcastOpen(false);
      await load(true);
    } catch (err: any) {
      setBroadcastMessage(err?.message || 'Failed to dispatch broadcast');
    } finally {
      setSendingBroadcast(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      load(true);
      const id = setInterval(() => load(false), 30000);
      return () => clearInterval(id);
    }, [load]),
  );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.head}>
        <View style={styles.headTop}>
          <MenuButton />
          <View style={styles.headActions}>
            {canBroadcast && (
              <Pressable
                onPress={() => {
                  setBroadcastMessage('');
                  setBroadcastOpen(true);
                }}
                style={styles.broadcastBtn}
              >
                <Ionicons name="megaphone" size={13} color={theme.onPrimary} />
                <Text style={styles.broadcastBtnText}>Announce</Text>
              </Pressable>
            )}
            {items.length > 0 && (
              <Pressable onPress={handleClearAll} disabled={clearing} style={[styles.clearBtn, clearing && { opacity: 0.5 }]}>
                <Ionicons name="trash-outline" size={13} color={theme.rose} />
                <Text style={styles.clearText}>{clearing ? 'Clearing…' : 'Clear'}</Text>
              </Pressable>
            )}
          </View>
        </View>
        <Text style={styles.title}>{canBroadcast ? 'Broadcasts & Alerts' : 'Alerts'}</Text>
        <Text style={styles.muted}>
          {canBroadcast
            ? 'Company announcements, executive notices & team alerts.'
            : 'Stay updated with announcements and automated shift reminders.'}
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => load(true)}
            tintColor={theme.primary}
            colors={[theme.primarySolid]}
          />
        }
      >
        {items.length === 0 ? (
          <View style={styles.emptyContainer}>
            <View style={styles.emptyIconCircle}>
              <Ionicons name="notifications-outline" size={32} color={theme.primary} />
            </View>
            <Text style={styles.emptyTitle}>All caught up!</Text>
            <Text style={styles.emptyBody}>
              No new alerts or shift reminders. Company announcements and automated notices will appear here.
            </Text>
            <View style={styles.emptyStatusPill}>
              <Ionicons name="sparkles" size={12} color={theme.emerald} />
              <Text style={styles.emptyStatusText}>Inbox is clean & quiet</Text>
            </View>
          </View>
        ) : (
          items.map((n) => {
            const meta = getNotificationMeta(n, theme);
            return (
              <View key={n.id} style={[styles.card, !n.read && styles.unread]}>
                <View style={styles.cardHead}>
                  <View style={[styles.tag, { backgroundColor: meta.bg }]}>
                    <Ionicons name={meta.icon} size={13} color={meta.color} />
                    <Text style={[styles.tagText, { color: meta.color }]}>{meta.label}</Text>
                  </View>
                  <Text style={styles.time}>{relativeTime(n.created_at)}</Text>
                </View>
                <Text style={styles.cardTitle}>{n.title}</Text>
                <Text style={styles.body}>{n.body}</Text>
                <View style={styles.senderRow}>
                  <Ionicons name="shield-outline" size={12} color={theme.textMuted} />
                  <Text style={styles.senderText}>{meta.sender}</Text>
                </View>
                {isMissedAlert(n.kind) ? (
                  <Pressable
                    style={styles.cta}
                    onPress={() => router.push({ pathname: '/(tabs)/requests', params: { form: 'regularization' } })}
                  >
                    <Text style={styles.ctaText}>Submit Correction</Text>
                    <Ionicons name="arrow-forward" size={14} color={theme.primary} />
                  </Pressable>
                ) : null}
                {n.kind === 'crm_lead' || String(n.kind).includes('crm') ? (
                  <Pressable
                    style={styles.cta}
                    onPress={() => {
                      const data = (n as any).data;
                      if (data?.lead_id) {
                        router.push({ pathname: '/pipeline/lead/[id]', params: { id: data.lead_id } });
                      } else {
                        router.push('/(tabs)/pipeline');
                      }
                    }}
                  >
                    <Text style={styles.ctaText}>Open in Sales Pipeline</Text>
                    <Ionicons name="arrow-forward" size={14} color={theme.primary} />
                  </Pressable>
                ) : null}
                {n.kind === 'daily_log_reminder' || String(n.kind).includes('daily_log') || String(n.kind).includes('log_reminder') ? (
                  <Pressable
                    style={styles.cta}
                    onPress={() => {
                      const data = (n as any).data;
                      if (data?.date) {
                        router.navigate({ pathname: '/(tabs)/daily-log', params: { date: data.date } } as any);
                      } else {
                        router.navigate('/(tabs)/daily-log' as any);
                      }
                    }}
                  >
                    <Text style={styles.ctaText}>Open Daily Log</Text>
                    <Ionicons name="arrow-forward" size={14} color={theme.primary} />
                  </Pressable>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>

      {/* BROADCAST ANNOUNCEMENT MODAL */}
      <Modal
        visible={broadcastOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setBroadcastOpen(false);
        }}
      >
        <KeyboardAvoidingView behavior="padding" style={styles.centerModalWrapper}>
          <Pressable style={styles.backdropPressable} onPress={Keyboard.dismiss} />
          <View style={styles.centerCard}>
            <View style={styles.modalHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Send Announcement</Text>
                <Text style={styles.modalSubtitle}>
                  Instant push notification sent to all active employees.
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setBroadcastOpen(false);
                }}
                hitSlop={12}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={20} color={theme.slate} />
              </Pressable>
            </View>

            <View style={{ marginTop: 10, marginBottom: 8 }}>
              <Text style={styles.inputLabel}>Title</Text>
              <TextInput
                style={styles.titleInput}
                placeholder="e.g. Office Event / Important Announcement"
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={bTitle}
                onChangeText={setBTitle}
                maxLength={100}
              />
            </View>

            <View style={{ marginBottom: 12 }}>
              <Text style={styles.inputLabel}>Message</Text>
              <TextInput
                style={styles.centerInput}
                placeholder="Write your announcement details here..."
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={bBody}
                onChangeText={setBBody}
                multiline
                maxLength={300}
                textAlignVertical="top"
              />
              <Text style={styles.counter}>{bBody.length}/300</Text>
            </View>

            {Boolean(broadcastMessage) && (
              <Text style={styles.broadcastErrorText}>{broadcastMessage}</Text>
            )}

            <Pressable
              style={[
                styles.modalSubmitBtn,
                {
                  backgroundColor: theme.primarySolid,
                  opacity: !bTitle.trim() || !bBody.trim() || sendingBroadcast ? 0.45 : 1,
                },
              ]}
              onPress={handleSendBroadcast}
              disabled={!bTitle.trim() || !bBody.trim() || sendingBroadcast}
            >
              {sendingBroadcast ? (
                <ActivityIndicator color={theme.onPrimary} />
              ) : (
                <Text style={styles.modalSubmitBtnText}>Send Push Broadcast</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setBroadcastOpen(false);
              }}
              style={{ marginTop: 10, paddingVertical: 6 }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (t: ThemeTokens) => ({
  safe: { flex: 1, backgroundColor: t.bg },
  scroll: { paddingHorizontal: 16, paddingBottom: 140 },
  head: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12, gap: 8 },
  headTop: { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, gap: 8 },
  headActions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    flexWrap: 'wrap' as const,
    justifyContent: 'flex-end' as const,
    gap: 6,
    flexShrink: 1,
  },
  title: { fontSize: 26, fontWeight: '800' as const, color: t.text },
  muted: { color: t.textMuted, marginTop: 4, lineHeight: 18 },
  clearBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    backgroundColor: t.roseBg,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: t.roseBorder,
  },
  clearText: { color: t.rose, fontWeight: '800' as const, fontSize: 12 },
  card: {
    backgroundColor: t.card,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: t.border,
  },
  unread: {
    borderColor: t.indigoBorder,
    backgroundColor: t.isDark ? t.surfaceElevated : t.indigoBg,
  },
  cardHead: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, alignItems: 'center' as const },
  tag: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  tagText: { fontWeight: '800' as const, fontSize: 11 },
  time: { color: t.textMuted, fontSize: 12 },
  cardTitle: { fontWeight: '800' as const, color: t.text, marginTop: 8, fontSize: 15 },
  body: { marginTop: 6, color: t.text, lineHeight: 20 },
  senderRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 5, marginTop: 10 },
  senderText: { color: t.textMuted, fontSize: 11, fontWeight: '600' as const },
  cta: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 6, marginTop: 12 },
  ctaText: { color: t.primary, fontWeight: '800' as const },
  emptyContainer: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingVertical: 44,
    paddingHorizontal: 20,
    backgroundColor: t.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: t.border,
    marginTop: 10,
  },
  emptyIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: t.indigoBg,
    borderWidth: t.isDark ? 1 : 0,
    borderColor: t.indigoBorder,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginBottom: 16,
  },
  emptyTitle: {
    fontWeight: '800' as const,
    color: t.text,
    fontSize: 18,
    textAlign: 'center' as const,
  },
  emptyBody: {
    color: t.textMuted,
    marginTop: 6,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center' as const,
    maxWidth: 280,
  },
  emptyStatusPill: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    backgroundColor: t.emeraldBg,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    marginTop: 18,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
  },
  emptyStatusText: {
    color: t.emerald,
    fontSize: 12,
    fontWeight: '700' as const,
  },
  broadcastBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    backgroundColor: t.primarySolid,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  broadcastBtnText: {
    color: t.onPrimary,
    fontWeight: '800' as const,
    fontSize: 12,
  },
  centerModalWrapper: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 20,
  },
  backdropPressable: { ...StyleSheet.absoluteFill },
  centerCard: {
    width: '100%' as const,
    maxWidth: 400,
    backgroundColor: t.surfaceElevated,
    borderRadius: 22,
    borderWidth: t.isDark ? 1 : 0,
    borderColor: t.borderStrong,
    padding: 20,
    shadowColor: t.shadowColor,
    shadowOpacity: t.isDark ? 0.5 : 0.25,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },
  modalHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    justifyContent: 'space-between' as const,
    marginBottom: 8,
    gap: 8,
  },
  modalTitle: {
    fontWeight: '800' as const,
    fontSize: 16,
    color: t.text,
  },
  modalSubtitle: {
    color: t.textMuted,
    marginTop: 4,
    fontSize: 13,
  },
  modalCloseBtn: {
    backgroundColor: t.neutralBg,
    borderRadius: 999,
    padding: 4,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700' as const,
    color: t.slate,
    marginBottom: 4,
  },
  titleInput: {
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: t.text,
    backgroundColor: t.inputBg,
  },
  centerInput: {
    minHeight: 85,
    maxHeight: 130,
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 12,
    padding: 12,
    color: t.text,
    fontSize: 14,
    backgroundColor: t.inputBg,
  },
  counter: {
    alignSelf: 'flex-end' as const,
    color: t.textMuted,
    fontSize: 11,
    marginTop: 4,
  },
  broadcastErrorText: {
    color: t.rose,
    fontSize: 12,
    fontWeight: '700' as const,
    textAlign: 'center' as const,
    marginBottom: 8,
  },
  modalSubmitBtn: {
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginTop: 4,
  },
  modalSubmitBtnText: {
    color: t.onPrimary,
    fontSize: 15,
    fontWeight: '800' as const,
  },
  cancelText: {
    color: t.textMuted,
    textAlign: 'center' as const,
    fontWeight: '700' as const,
    fontSize: 13,
  },
});

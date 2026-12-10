import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  Text,
  TextInput,
  View,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusEffect } from 'expo-router';
import { Clock, MessageSquare, Share2, SquarePen, Trash2, Users } from 'lucide-react-native';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../src/theme';
import { Card } from '../../src/ui/Card';
import { TaskListSkeleton } from '../../src/ui/Skeleton';
import { useTabBarOffset } from '../../src/ui/layout';
import { KeyboardAvoidingContainer, KeyboardAwareScrollView } from '../../src/ui/KeyboardAware';
import { TaskFormModal } from '../../src/components/tasks/TaskFormModal';
import { TaskShareSheet } from '../../src/components/tasks/TaskShareSheet';
import { LogWorkModal } from '../../src/components/daily-log/LogWorkModal';
import { useAuth } from '../../src/context/AuthContext';
import {
  addTaskComment,
  asCommentList,
  assignmentPeers,
  canLogTimeOn,
  changeTaskStage,
  deleteTask,
  getTask,
  isGroupedAssignment,
  nextAllowedStage,
  stageLabel,
  stageTone,
  subtaskProgressLabel,
  type Task,
} from '../../src/lib/tasks';

function prettyDate(iso?: string | null) {
  if (!iso) return '';
  try {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export default function TaskDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const tabOffset = useTabBarOffset();
  const [task, setTask] = useState<Task | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [commentText, setCommentText] = useState('');

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      setTask(await getTask(String(id)));
    } catch (err: any) {
      Alert.alert('Could not open task', err?.message || 'Try again');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const canEdit = Boolean(task && !task.view_only);
  // Daily-log rule (server-enforced): only the assignee, or an admin, logs time on a task.
  const canLog = Boolean(task && user && canLogTimeOn(user, task));
  const upcoming = task ? nextAllowedStage(user, task) : null;

  const confirmAdvance = () => {
    if (!task || !upcoming || task.view_only) return;
    Alert.alert(`Move to ${stageLabel(upcoming)}?`, `This will change the status from ${stageLabel(task.status)}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Move to ${stageLabel(upcoming)}`,
        onPress: async () => {
          setBusy(true);
          try {
            setTask(await changeTaskStage(task.id, upcoming));
          } catch (err: any) {
            Alert.alert('Could not update status', err?.message || 'Try again');
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  const sendComment = async () => {
    if (!task || !commentText.trim()) return;
    setBusy(true);
    try {
      const comments = asCommentList(await addTaskComment(task.id, commentText.trim()));
      setTask({ ...task, comments, comments_count: comments.length });
      setCommentText('');
    } catch (err: any) {
      Alert.alert('Comment failed', err?.message || 'Try again');
    } finally {
      setBusy(false);
    }
  };

  const onDelete = () => {
    if (!task) return;
    Alert.alert(`Delete task "${task.title}"?`, 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete task',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            await deleteTask(task.id);
            router.back();
          } catch (err: any) {
            Alert.alert('Delete failed', err?.message || 'Try again');
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  if (loading && !task) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <TaskListSkeleton rows={4} />
      </View>
    );
  }
  if (!task) {
    return (
      <View style={[styles.center, { backgroundColor: theme.bg }]}>
        <Text style={{ color: theme.textMuted }}>Task not found.</Text>
      </View>
    );
  }

  const comments = asCommentList(task.comments);
  const peers = assignmentPeers(task);
  const isGrouped = isGroupedAssignment(task);
  const assigneesCount = task.assignment_group?.total_count || peers.length;

  return (
    <KeyboardAvoidingContainer style={{ flex: 1, backgroundColor: theme.bg }}>
      <KeyboardAwareScrollView
        contentContainerStyle={[styles.pad, { paddingBottom: tabOffset + 24 }]}
        extraScrollHeight={40}
        extraBottomPadding={28}
      >
        <View style={styles.topRow}>
          <View style={styles.serialGroup}>
            <Text style={[styles.serial, { color: theme.textMuted }]}>{task.serial || 'TASK'}</Text>
            {isGrouped ? (
              <View
                style={[
                  styles.groupBadge,
                  { backgroundColor: theme.indigoBg, borderColor: theme.indigoBorder },
                ]}
              >
                <Users size={12} color={theme.primary} />
                <Text style={[styles.groupBadgeText, { color: theme.primary }]}>
                  {assigneesCount} Assignees
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.actions}>
            <Pressable
              onPress={() => setShareOpen(true)}
              accessibilityLabel="Share task"
              style={[styles.iconBtn, { backgroundColor: theme.emeraldBg, borderColor: theme.emeraldBorder }]}
            >
              <Share2 size={20} color={theme.emerald} strokeWidth={2.2} />
            </Pressable>
            {canLog ? (
              <Pressable
                onPress={() => setLogModalOpen(true)}
                style={[styles.iconBtn, { backgroundColor: theme.indigoBg, borderColor: theme.indigoBorder }]}
              >
                <Clock size={20} color={theme.primary} strokeWidth={2.2} />
              </Pressable>
            ) : null}
            {canEdit ? (
              <Pressable
                onPress={() => setFormOpen(true)}
                style={[styles.iconBtn, { backgroundColor: theme.indigoBg, borderColor: theme.indigoBorder }]}
              >
                <SquarePen size={20} color={theme.primary} strokeWidth={2.2} />
              </Pressable>
            ) : null}
            {canEdit ? (
              <Pressable
                onPress={onDelete}
                disabled={busy}
                style={[styles.iconBtn, { backgroundColor: theme.roseBg, borderColor: theme.roseBorder }]}
              >
                <Trash2 size={20} color={theme.rose} strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </View>
        </View>
        <Text style={[styles.title, { color: theme.text }]}>{task.title}</Text>

        <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>Status</Text>
        <Text style={[styles.statusNow, { color: theme.text }]}>{stageLabel(task.status)}</Text>
        {canEdit && upcoming ? (
          <Pressable
            onPress={confirmAdvance}
            disabled={busy}
            style={[styles.nextBtn, { opacity: busy ? 0.6 : 1 }]}
          >
            {busy ? (
              <ActivityIndicator color={theme.onPrimary} />
            ) : (
              <Text style={styles.nextBtnText}>Move to {stageLabel(upcoming)}</Text>
            )}
          </Pressable>
        ) : null}

        <Card>
          {isGrouped ? (
            <View style={styles.assigneesBlock}>
              <View style={styles.assigneesHeaderRow}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Users size={14} color={theme.primary} />
                  <Text style={[styles.label, { color: theme.text, fontWeight: '700' }]}>
                    Assignees ({assigneesCount})
                  </Text>
                </View>
                <Text style={[styles.assigneeProgressText, { color: theme.textMuted }]}>
                  {task.assignment_group?.done_count ?? peers.filter((p) => p.status === 'completed').length} of {assigneesCount} completed
                </Text>
              </View>
              <View style={styles.peersList}>
                {peers.map((peer) => {
                  const isCurrent = peer.id === task.id;
                  const tone = stageTone(peer.status, theme);
                  return (
                    <Pressable
                      key={peer.id}
                      disabled={isCurrent}
                      onPress={() => router.push(`/tasks/${peer.id}`)}
                      style={[
                        styles.peerRow,
                        {
                          backgroundColor: isCurrent ? theme.surfaceSunken : theme.surface,
                          borderColor: isCurrent ? theme.primary : theme.border,
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={[styles.peerName, { color: theme.text, fontWeight: isCurrent ? '700' : '500' }]}>
                            {peer.assignee_name || 'Unassigned'}
                          </Text>
                          {isCurrent && (
                            <Text style={[styles.peerCurrentBadge, { color: theme.primary }]}>
                              (Current)
                            </Text>
                          )}
                        </View>
                        {peer.serial ? (
                          <Text style={[styles.peerSerial, { color: theme.textMuted }]}>{peer.serial}</Text>
                        ) : null}
                      </View>
                      <View style={[styles.peerStatusBadge, { backgroundColor: tone.bg }]}>
                        <View style={[styles.peerStatusDot, { backgroundColor: tone.color }]} />
                        <Text style={[styles.peerStatusText, { color: tone.color }]}>
                          {stageLabel(peer.status)}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : (
            <>
              <Text style={[styles.label, { color: theme.textMuted }]}>Assignee</Text>
              <Text style={[styles.value, { color: theme.text }]}>
                {task.assignee_name || 'Unassigned'}
                {task.department ? ` · ${task.department}` : ''}
              </Text>
            </>
          )}
          <Text style={[styles.label, { color: theme.textMuted, marginTop: 12 }]}>Start date</Text>
          <Text style={[styles.value, { color: theme.text }]}>{prettyDate(task.start_date) || 'Not set'}</Text>
          <Text style={[styles.label, { color: theme.textMuted, marginTop: 12 }]}>Due</Text>
          <Text style={[styles.value, { color: theme.text }]}>
            {task.due_date
              ? `${prettyDate(task.due_date)}${task.due_time ? ` · ${task.due_time}` : ''}`
              : 'No due date'}
          </Text>
          <Text style={[styles.label, { color: theme.textMuted, marginTop: 12 }]}>Logged vs Estimate</Text>
          <Text style={[styles.value, { color: theme.text }]}>
            <Text style={{ color: theme.primary, fontWeight: '800' }}>{task.logged_hours || 0}h</Text>
            {task.estimate_hours != null ? ` / ${task.estimate_hours}h estimated` : ' logged'}
          </Text>
          {task.subtasks_logged_hours != null ? (
            <Text style={[styles.peerSerial, { color: theme.textMuted }]}>
              {task.own_logged_hours || 0}h on this task · {task.subtasks_logged_hours}h on sub-tasks
            </Text>
          ) : null}
          <Text style={[styles.label, { color: theme.textMuted, marginTop: 12 }]}>Related client</Text>
          <Text style={[styles.value, { color: theme.text }]}>{task.client_name || 'None'}</Text>
          <Text style={[styles.label, { color: theme.textMuted, marginTop: 12 }]}>Priority</Text>
          <Text style={[styles.value, { color: theme.text, textTransform: 'capitalize' }]}>{task.priority}</Text>
        </Card>

        {task.parent ? (
          <Card>
            <Text style={[styles.label, { color: theme.textMuted }]}>Part of</Text>
            <Text style={[styles.value, { color: theme.text }]}>
              {task.parent.serial ? `${task.parent.serial} · ` : ''}
              {task.parent.title || ''}
              {task.parent.assignee_name ? ` (lead: ${task.parent.assignee_name})` : ''}
            </Text>
          </Card>
        ) : null}

        {subtaskProgressLabel(task) ? (
          <Card>
            <Text style={[styles.label, { color: theme.textMuted }]}>Sub-tasks</Text>
            <View style={[styles.subProgressTrack, { backgroundColor: theme.surfaceSunken }]} testID="task-subtask-progress">
              <View
                style={[
                  styles.subProgressFill,
                  { backgroundColor: theme.primary, width: `${Math.max(0, Math.min(100, task.subtask_progress ?? 0))}%` },
                ]}
              />
            </View>
            <Text style={[styles.peerSerial, { color: theme.textMuted, marginBottom: 8 }]}>{subtaskProgressLabel(task)}</Text>
            {(task.subtasks || []).map((sub) => {
              const tone = stageTone(sub.status, theme);
              return (
                <Pressable
                  key={sub.id}
                  onPress={() => router.push(`/tasks/${sub.id}`)}
                  style={[styles.peerRow, { backgroundColor: theme.surface, borderColor: theme.border }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.peerName, { color: theme.text }]} numberOfLines={1}>
                      {sub.title}
                    </Text>
                    <Text style={[styles.peerSerial, { color: theme.textMuted }]}>
                      {sub.serial ? `${sub.serial} · ` : ''}
                      {sub.assignee_name || 'Unassigned'}
                    </Text>
                  </View>
                  <View style={[styles.peerStatusBadge, { backgroundColor: tone.bg }]}>
                    <View style={[styles.peerStatusDot, { backgroundColor: tone.color }]} />
                    <Text style={[styles.peerStatusText, { color: tone.color }]}>{stageLabel(sub.status)}</Text>
                  </View>
                </Pressable>
              );
            })}
          </Card>
        ) : null}

        {task.description ? (
          <Card>
            <Text style={[styles.label, { color: theme.textMuted }]}>Description</Text>
            <Text style={[styles.body, { color: theme.text }]}>{task.description}</Text>
          </Card>
        ) : null}

        <Card>
          <View style={styles.commentHead}>
            <MessageSquare size={16} color={theme.primary} />
            <Text style={[styles.label, { color: theme.text }]}>
              Discussion ({comments.length})
            </Text>
          </View>
          {comments.length === 0 ? (
            <Text style={[styles.emptyComments, { color: theme.textMuted }]}>No comments yet.</Text>
          ) : (
            comments.map((c) => (
              <View
                key={c.id}
                style={[styles.comment, { backgroundColor: theme.surfaceSunken, borderColor: theme.border }]}
              >
                <View style={styles.commentMeta}>
                  <Text style={[styles.commentName, { color: theme.text }]}>{c.user_name}</Text>
                  <Text style={[styles.commentTime, { color: theme.textMuted }]}>
                    {c.created_at
                      ? new Date(c.created_at).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : ''}
                  </Text>
                </View>
                <Text style={[styles.commentBody, { color: theme.textMuted }]}>{c.text}</Text>
              </View>
            ))
          )}
          <View style={styles.commentBox}>
            <TextInput
              value={commentText}
              onChangeText={setCommentText}
              placeholder="Write a comment..."
              placeholderTextColor={theme.textMuted}
              keyboardAppearance={theme.isDark ? 'dark' : 'light'}
              style={styles.commentInput}
            />
            <Pressable
              onPress={() => void sendComment()}
              disabled={busy || !commentText.trim()}
              style={[
                styles.sendBtn,
                { opacity: busy || !commentText.trim() ? 0.5 : 1 },
              ]}
            >
              {busy ? <ActivityIndicator color={theme.onPrimary} size="small" /> : <Text style={styles.sendText}>Send</Text>}
            </Pressable>
          </View>
        </Card>
      </KeyboardAwareScrollView>

      <TaskFormModal
        visible={formOpen}
        task={task}
        onClose={() => setFormOpen(false)}
        onSaved={(updated) => {
          setTask(updated);
          setFormOpen(false);
        }}
      />

      <LogWorkModal
        visible={logModalOpen}
        initialTask={task}
        onClose={() => setLogModalOpen(false)}
        onCreated={() => {
          void load();
        }}
        onSaved={() => {
          void load();
        }}
      />

      <TaskShareSheet
        visible={shareOpen}
        task={task}
        companySlug={user?.company?.slug}
        onClose={() => setShareOpen(false)}
      />
    </KeyboardAvoidingContainer>
  );
}

const createStyles = (t: ThemeTokens) =>
  ({
    subProgressTrack: { height: 6, borderRadius: 3, overflow: 'hidden', marginTop: 6, marginBottom: 4 },
    subProgressFill: { height: 6, borderRadius: 3 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    pad: { padding: 16, gap: 12 },
    topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    serialGroup: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    serial: { fontSize: 12, fontWeight: '500' },
    groupBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      borderWidth: 1,
    },
    groupBadgeText: { fontSize: 11, fontWeight: '700' },
    actions: { flexDirection: 'row', gap: 8 },
    iconBtn: {
      width: 44,
      height: 44,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.5,
    },
    title: { fontSize: 22, fontWeight: '700' },
    sectionLabel: { fontSize: 12, fontWeight: '500', marginTop: 4 },
    statusNow: { fontSize: 16, fontWeight: '600' },
    nextBtn: {
      alignSelf: 'flex-start',
      borderRadius: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      minHeight: 44,
      justifyContent: 'center',
      backgroundColor: t.primarySolid,
    },
    nextBtnText: { color: t.onPrimary, fontWeight: '600', fontSize: 14 },
    label: { fontSize: 12, fontWeight: '500' },
    value: { fontSize: 15, fontWeight: '400', marginTop: 4 },
    assigneesBlock: { gap: 8 },
    assigneesHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 4,
    },
    assigneeProgressText: { fontSize: 11, fontWeight: '600' },
    peersList: { gap: 6 },
    peerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
    },
    peerName: { fontSize: 13 },
    peerCurrentBadge: { fontSize: 11, fontWeight: '600' },
    peerSerial: { fontSize: 11, marginTop: 2 },
    peerStatusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
    },
    peerStatusDot: { width: 6, height: 6, borderRadius: 3 },
    peerStatusText: { fontSize: 11, fontWeight: '700' },
    body: { fontSize: 14, lineHeight: 20, marginTop: 6, fontWeight: '400' },
    commentHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
    emptyComments: { fontSize: 13, fontStyle: 'italic', marginBottom: 10 },
    comment: { borderWidth: 1, borderRadius: 12, padding: 10, marginBottom: 8 },
    commentMeta: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
    commentName: { fontSize: 13, fontWeight: '600' },
    commentTime: { fontSize: 11 },
    commentBody: { fontSize: 13, lineHeight: 18, marginTop: 6 },
    commentBox: { flexDirection: 'row', gap: 8, marginTop: 8 },
    commentInput: {
      flex: 1,
      borderWidth: 1,
      borderColor: t.borderStrong,
      backgroundColor: t.inputBg,
      color: t.text,
      borderRadius: 12,
      paddingHorizontal: 12,
      minHeight: 44,
      fontSize: 14,
    },
    sendBtn: {
      borderRadius: 12,
      paddingHorizontal: 14,
      justifyContent: 'center',
      backgroundColor: t.primarySolid,
    },
    sendText: { color: t.onPrimary, fontWeight: '600' },
  }) satisfies Record<string, ViewStyle | TextStyle | ImageStyle>;

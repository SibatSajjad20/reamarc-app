import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  Share,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  FileText,
  Link2,
  MessageCircle,
  Share2,
  X,
  Zap,
} from 'lucide-react-native';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import { listTaskAttachments, type Task, type TaskAttachment } from '../../lib/tasks';
import {
  buildMobileTaskShareText,
  buildMobileTaskShareUrl,
  buildMobileWhatsAppShareUrls,
  type MobileTaskShareFormatMode,
} from '../../lib/taskShare';
import { openWhatsAppText } from '../../lib/whatsapp';

interface Props {
  visible: boolean;
  task: Task | null;
  companySlug?: string | null;
  onClose: () => void;
}

export const TaskShareSheet: React.FC<Props> = ({
  visible,
  task,
  companySlug,
  onClose,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const [formatMode, setFormatMode] = useState<MobileTaskShareFormatMode>('whatsapp');
  const [attachments, setAttachments] = useState<TaskAttachment[] | undefined>(undefined);

  useEffect(() => {
    if (!visible || !task?.id) {
      setAttachments(undefined);
      return;
    }
    if (!task.attachments_count) {
      setAttachments(undefined);
      return;
    }
    let cancelled = false;
    void listTaskAttachments(task.id)
      .then((items) => {
        if (!cancelled) setAttachments(items);
      })
      .catch(() => {
        if (!cancelled) setAttachments(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, task?.id, task?.attachments_count]);

  const taskUrl = useMemo(
    () => (task ? buildMobileTaskShareUrl(task.id, companySlug) : ''),
    [task, companySlug],
  );

  const activeContent = useMemo(() => {
    if (!task) return '';
    return buildMobileTaskShareText(formatMode, task, {
      companySlug,
      attachments,
    });
  }, [formatMode, task, companySlug, attachments]);

  if (!task) return null;

  const handleShareLinkOnly = async () => {
    try {
      await Share.share({
        title: `${task.serial || 'TASK'} — ${task.title}`,
        message: taskUrl,
        url: taskUrl,
      });
    } catch (err: any) {
      Alert.alert('Could not share link', err?.message || 'Try again');
    }
  };

  const handleShareMessage = async () => {
    try {
      await Share.share({
        title: `[${task.serial || 'TASK'}] ${task.title}`,
        message: activeContent,
      });
    } catch (err: any) {
      Alert.alert('Could not share task', err?.message || 'Try again');
    }
  };

  const handleOpenWhatsApp = async () => {
    try {
      const { nativeUrl, webUrl } = buildMobileWhatsAppShareUrls(activeContent, taskUrl);
      await openWhatsAppText({ nativeUrl, webUrl });
    } catch (err: any) {
      Alert.alert('WhatsApp unavailable', err?.message || 'Could not open WhatsApp.');
    }
  };

  const showWhatsAppButton = formatMode === 'whatsapp' || formatMode === 'quick';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[styles.sheet, { paddingBottom: Math.max(24, insets.bottom + 14) }]}
          onPress={(e) => e.stopPropagation()}
        >
          <View style={styles.handle} />

          {/* Header */}
          <View style={styles.headerRow}>
            <View style={styles.headerLeft}>
              <View style={[styles.iconBadge, { backgroundColor: theme.indigoBg }]}>
                <Share2 size={18} color={theme.primary} />
              </View>
              <View style={styles.headerCopy}>
                <View style={styles.titleRow}>
                  {task.serial ? (
                    <View style={styles.serialPill}>
                      <Text style={styles.serialText}>{task.serial}</Text>
                    </View>
                  ) : null}
                  <Text style={styles.title} numberOfLines={1}>
                    Share task
                  </Text>
                </View>
                <Text style={styles.subtitle} numberOfLines={1}>
                  {task.title}
                </Text>
              </View>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={8}>
              <X size={18} color={theme.textMuted} />
            </Pressable>
          </View>

          {/* Direct Team Task Link Card */}
          <View style={styles.linkCard}>
            <View style={[styles.linkIconWrap, { backgroundColor: theme.indigoBg }]}>
              <Link2 size={15} color={theme.primary} />
            </View>
            <View style={styles.linkCopy}>
              <Text style={styles.linkLabel}>Team task link</Text>
              <Text style={styles.linkUrl} numberOfLines={1} selectable>
                {taskUrl}
              </Text>
              <Text style={styles.linkHint}>
                Visible to team members with access to this task
              </Text>
            </View>
            <Pressable
              onPress={() => void handleShareLinkOnly()}
              style={styles.linkBtn}
            >
              <Share2 size={13} color={theme.primary} />
              <Text style={styles.linkBtnText}>Link</Text>
            </Pressable>
          </View>

          {/* Format Tabs */}
          <View style={styles.tabsRow}>
            <Pressable
              onPress={() => setFormatMode('whatsapp')}
              style={[styles.tabBtn, formatMode === 'whatsapp' && styles.tabBtnActive]}
            >
              <MessageCircle
                size={14}
                color={formatMode === 'whatsapp' ? theme.text : theme.textMuted}
              />
              <Text
                style={[styles.tabText, formatMode === 'whatsapp' && styles.tabTextActive]}
              >
                WhatsApp
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setFormatMode('quick')}
              style={[styles.tabBtn, formatMode === 'quick' && styles.tabBtnActive]}
            >
              <Zap
                size={14}
                color={formatMode === 'quick' ? theme.text : theme.textMuted}
              />
              <Text style={[styles.tabText, formatMode === 'quick' && styles.tabTextActive]}>
                Quick ping
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setFormatMode('full')}
              style={[styles.tabBtn, formatMode === 'full' && styles.tabBtnActive]}
            >
              <FileText
                size={14}
                color={formatMode === 'full' ? theme.text : theme.textMuted}
              />
              <Text style={[styles.tabText, formatMode === 'full' && styles.tabTextActive]}>
                Full brief
              </Text>
            </Pressable>
          </View>

          {/* Live Preview */}
          <ScrollView
            style={styles.previewScroll}
            contentContainerStyle={styles.previewContent}
            showsVerticalScrollIndicator
          >
            <Text style={styles.previewText} selectable>
              {activeContent}
            </Text>
          </ScrollView>

          {/* Footer Actions */}
          <View style={styles.footerRow}>
            {showWhatsAppButton ? (
              <Pressable
                onPress={() => void handleOpenWhatsApp()}
                style={styles.whatsappBtn}
              >
                <MessageCircle size={16} color={theme.emeraldText} />
                <Text style={styles.whatsappBtnText}>Open in WhatsApp</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => void handleShareMessage()}
              style={styles.primaryBtn}
            >
              <Share2 size={16} color={theme.onPrimary} />
              <Text style={styles.primaryBtnText}>Share / Copy</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const createStyles = (t: ThemeTokens) =>
  ({
    backdrop: {
      flex: 1,
      backgroundColor: t.overlay,
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: t.surfaceElevated,
      borderTopWidth: 1,
      borderColor: t.borderStrong,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      paddingHorizontal: 18,
      paddingTop: 10,
      maxHeight: '86%',
    },
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: t.borderStrong,
      marginBottom: 12,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      marginBottom: 12,
    },
    headerLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minWidth: 0,
    },
    iconBadge: {
      width: 36,
      height: 36,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerCopy: {
      flex: 1,
      minWidth: 0,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    serialPill: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: t.surfaceSunken,
      borderWidth: 1,
      borderColor: t.border,
    },
    serialText: {
      fontSize: 11,
      fontWeight: '600',
      color: t.text,
    },
    title: {
      fontSize: 16,
      fontWeight: '700',
      color: t.text,
    },
    subtitle: {
      fontSize: 12,
      color: t.textMuted,
      marginTop: 2,
    },
    closeBtn: {
      width: 32,
      height: 32,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: t.surfaceSunken,
    },
    linkCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 10,
      borderRadius: 12,
      backgroundColor: t.surfaceSunken,
      borderWidth: 1,
      borderColor: t.border,
      marginBottom: 12,
    },
    linkIconWrap: {
      width: 30,
      height: 30,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    linkCopy: {
      flex: 1,
      minWidth: 0,
    },
    linkLabel: {
      fontSize: 12,
      fontWeight: '600',
      color: t.text,
    },
    linkUrl: {
      fontSize: 11,
      color: t.textMuted,
      marginTop: 1,
    },
    linkHint: {
      fontSize: 10,
      color: t.textSubtle,
      marginTop: 2,
    },
    linkBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: 9,
      backgroundColor: t.indigoBg,
      borderWidth: 1,
      borderColor: t.indigoBorder,
    },
    linkBtnText: {
      fontSize: 12,
      fontWeight: '600',
      color: t.primary,
    },
    tabsRow: {
      flexDirection: 'row',
      gap: 4,
      padding: 4,
      borderRadius: 12,
      backgroundColor: t.surfaceSunken,
      borderWidth: 1,
      borderColor: t.border,
      marginBottom: 10,
    },
    tabBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      paddingVertical: 8,
      borderRadius: 8,
    },
    tabBtnActive: {
      backgroundColor: t.surface,
      borderWidth: 1,
      borderColor: t.border,
    },
    tabText: {
      fontSize: 12,
      fontWeight: '500',
      color: t.textMuted,
    },
    tabTextActive: {
      fontWeight: '700',
      color: t.text,
    },
    previewScroll: {
      maxHeight: 240,
      borderRadius: 12,
      backgroundColor: t.surfaceSunken,
      borderWidth: 1,
      borderColor: t.border,
      marginBottom: 14,
    },
    previewContent: {
      padding: 12,
    },
    previewText: {
      fontSize: 13,
      lineHeight: 19,
      color: t.text,
    },
    footerRow: {
      flexDirection: 'row',
      gap: 10,
    },
    whatsappBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      minHeight: 46,
      paddingHorizontal: 12,
      borderRadius: 12,
      backgroundColor: t.emeraldBg,
      borderWidth: 1,
      borderColor: t.emeraldBorder,
    },
    whatsappBtnText: {
      fontSize: 13,
      fontWeight: '700',
      color: t.emeraldText,
    },
    primaryBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      minHeight: 46,
      paddingHorizontal: 12,
      borderRadius: 12,
      backgroundColor: t.primarySolid,
    },
    primaryBtnText: {
      fontSize: 13,
      fontWeight: '700',
      color: t.onPrimary,
    },
  }) satisfies Record<string, ViewStyle | TextStyle>;

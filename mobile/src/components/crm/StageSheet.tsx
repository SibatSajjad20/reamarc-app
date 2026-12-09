import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import { formatCrmStage } from '../../ui/format';
import type { CrmPipelineStage } from '../../types/crm';

interface StageSheetProps {
  visible: boolean;
  stages: CrmPipelineStage[];
  currentStage?: string | null;
  outcome?: string | null;
  leadName?: string;
  updatingStageId?: string | null;
  onClose: () => void;
  onSelectStage: (stageId: string, stageName?: string) => void;
  onMarkWon: () => void;
  onMarkLost: () => void;
}

export const StageSheet: React.FC<StageSheetProps> = ({
  visible,
  stages,
  currentStage,
  outcome,
  leadName,
  updatingStageId,
  onClose,
  onSelectStage,
  onMarkWon,
  onMarkLost,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const isClosed = Boolean(outcome);
  const isUpdating = Boolean(updatingStageId);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={isUpdating ? undefined : onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.handle} />
          <Text style={styles.title}>Pipeline stage</Text>
          <Text style={styles.subtitle}>
            {leadName
              ? `Move "${leadName}" through the sales pipeline`
              : 'Move this lead through the sales pipeline'}
          </Text>

          <View style={styles.stageList}>
            {stages.map((st) => {
              const active = currentStage === st.id && !isClosed;
              const isTargetUpdating = updatingStageId === st.id;
              return (
                <TouchableOpacity
                  key={st.id}
                  style={[
                    styles.stageRow,
                    active ? styles.stageRowActive : null,
                    isUpdating && !isTargetUpdating ? styles.stageRowDisabled : null,
                  ]}
                  onPress={() => onSelectStage(st.id, st.name)}
                  disabled={isClosed || isUpdating}
                >
                  <Text
                    style={[
                      styles.stageLabel,
                      active ? styles.stageLabelActive : null,
                      isUpdating && !isTargetUpdating ? styles.stageLabelDisabled : null,
                    ]}
                  >
                    {formatCrmStage(st.id)}
                  </Text>
                  {isTargetUpdating ? (
                    <ActivityIndicator size="small" color={theme.primary} />
                  ) : active ? (
                    <Ionicons name="checkmark" size={18} color={theme.primary} />
                  ) : null}
                </TouchableOpacity>
              );
            })}
          </View>

          {!isClosed ? (
            <View style={styles.outcomeRow}>
              <TouchableOpacity
                style={[styles.wonBtn, isUpdating ? styles.btnDisabled : null]}
                onPress={onMarkWon}
                disabled={isUpdating}
              >
                <Ionicons name="trophy-outline" size={16} color={theme.emerald} />
                <Text style={styles.wonText}>Mark won</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.lostBtn, isUpdating ? styles.btnDisabled : null]}
                onPress={onMarkLost}
                disabled={isUpdating}
              >
                <Ionicons name="close-circle-outline" size={16} color={theme.rose} />
                <Text style={styles.lostText}>Mark lost</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.closedBanner}>
              <Text style={styles.closedText}>
                Closed as {String(outcome).toUpperCase()}
              </Text>
            </View>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const createStyles = (t: ThemeTokens) => ({
  backdrop: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'flex-end' as const,
  },
  sheet: {
    backgroundColor: t.surfaceElevated,
    borderTopWidth: 1,
    borderColor: t.borderStrong,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 28,
  },
  handle: {
    alignSelf: 'center' as const,
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: t.borderStrong,
    marginBottom: 14,
  },
  title: {
    fontSize: 17,
    fontWeight: '700' as const,
    color: t.text,
  },
  subtitle: {
    fontSize: 13,
    color: t.textMuted,
    marginTop: 4,
    marginBottom: 16,
  },
  stageList: {
    gap: 8,
  },
  stageRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
  },
  stageRowActive: {
    backgroundColor: t.indigoBg,
    borderColor: t.indigoBorder,
  },
  stageRowDisabled: {
    opacity: 0.5,
  },
  stageLabel: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: t.slate,
  },
  stageLabelActive: {
    color: t.primary,
    fontWeight: '700' as const,
  },
  stageLabelDisabled: {
    color: t.textMuted,
  },
  outcomeRow: {
    flexDirection: 'row' as const,
    gap: 10,
    marginTop: 16,
  },
  wonBtn: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.emeraldBg,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
    paddingVertical: 12,
    borderRadius: 12,
  },
  wonText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.emerald,
  },
  lostBtn: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.roseBg,
    borderWidth: 1,
    borderColor: t.roseBorder,
    paddingVertical: 12,
    borderRadius: 12,
  },
  lostText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.rose,
  },
  btnDisabled: {
    opacity: 0.5,
  },
  closedBanner: {
    marginTop: 16,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: 'center' as const,
  },
  closedText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.textMuted,
  },
});

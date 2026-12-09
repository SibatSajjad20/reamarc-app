import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import { formatCrmStage } from '../../ui/format';
import type { CrmPipelineStage } from '../../types/crm';

export type QuickFilter = 'all' | 'uncontacted' | 'overdue' | 'today' | 'scheduled' | 'idle';

const STATUS_OPTIONS: { id: QuickFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'uncontacted', label: 'Uncontacted' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'today', label: 'Today' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'idle', label: 'Idle' },
];

const CLOSED_STAGE_OPTIONS = [
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'trash', label: 'Trash' },
];

interface PipelineFilterSheetProps {
  visible: boolean;
  mode?: 'leads' | 'deals';
  stages: CrmPipelineStage[];
  quickFilter: QuickFilter;
  selectedStage: string;
  onClose: () => void;
  onChangeQuickFilter: (value: QuickFilter) => void;
  onChangeStage: (value: string) => void;
  onClear: () => void;
}

export function filterSummary(quickFilter: QuickFilter, selectedStage: string): string | null {
  const parts: string[] = [];
  if (quickFilter !== 'all') {
    parts.push(STATUS_OPTIONS.find((o) => o.id === quickFilter)?.label || quickFilter);
  }
  if (selectedStage !== 'all') {
    parts.push(formatCrmStage(selectedStage));
  }
  return parts.length ? parts.join(' · ') : null;
}

export const PipelineFilterSheet: React.FC<PipelineFilterSheetProps> = ({
  visible,
  mode = 'leads',
  stages,
  quickFilter,
  selectedStage,
  onClose,
  onChangeQuickFilter,
  onChangeStage,
  onClear,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const hasFilters =
    (mode === 'leads' && quickFilter !== 'all') || selectedStage !== 'all';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.handle} />
          <View style={styles.headerRow}>
            <View style={styles.titleRow}>
              <Ionicons name="options-outline" size={18} color={theme.text} />
              <Text style={styles.title}>Filters</Text>
            </View>
            {hasFilters ? (
              <TouchableOpacity onPress={onClear} hitSlop={8}>
                <Text style={styles.clearText}>Clear</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {mode === 'leads' ? (
            <>
              <Text style={styles.sectionLabel}>Follow-Up Status</Text>
              <View style={styles.chipWrap}>
                {STATUS_OPTIONS.map((opt) => {
                  const active = quickFilter === opt.id;
                  return (
                    <TouchableOpacity
                      key={opt.id}
                      style={[styles.chip, active ? styles.chipActive : null]}
                      onPress={() => onChangeQuickFilter(opt.id)}
                    >
                      <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          ) : null}

          <Text style={styles.sectionLabel}>{mode === 'leads' ? 'Lead Stage' : 'Deal Stage'}</Text>
          <ScrollView style={styles.stageScroll} showsVerticalScrollIndicator={false}>
            <View style={styles.chipWrap}>
              <TouchableOpacity
                style={[styles.chip, selectedStage === 'all' ? styles.chipActive : null]}
                onPress={() => onChangeStage('all')}
              >
                <Text
                  style={[
                    styles.chipText,
                    selectedStage === 'all' ? styles.chipTextActive : null,
                  ]}
                >
                  All stages
                </Text>
              </TouchableOpacity>
              {stages.map((st) => {
                const active = selectedStage === st.id;
                return (
                  <TouchableOpacity
                    key={st.id}
                    style={[styles.chip, active ? styles.chipActive : null]}
                    onPress={() => onChangeStage(st.id)}
                  >
                    <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
                      {formatCrmStage(st.id)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
              {mode === 'leads'
                ? CLOSED_STAGE_OPTIONS.map((option) => {
                    const active = selectedStage === option.id;
                    return (
                      <TouchableOpacity
                        key={option.id}
                        style={[styles.chip, active ? styles.chipActive : null]}
                        onPress={() => onChangeStage(option.id)}
                      >
                        <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
                          {option.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })
                : null}
            </View>
          </ScrollView>

          <TouchableOpacity style={styles.doneBtn} onPress={onClose}>
            <Text style={styles.doneBtnText}>Done</Text>
          </TouchableOpacity>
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
    maxHeight: '80%' as const,
  },
  handle: {
    alignSelf: 'center' as const,
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: t.borderStrong,
    marginBottom: 14,
  },
  headerRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'flex-start' as const,
    marginBottom: 16,
  },
  titleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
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
  },
  clearText: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: t.primary,
    marginTop: 4,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700' as const,
    color: t.textMuted,
    marginBottom: 8,
    marginTop: 4,
  },
  chipWrap: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: 8,
    marginBottom: 16,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
  },
  chipActive: {
    backgroundColor: t.primarySolid,
    borderColor: t.primarySolid,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.slate,
  },
  chipTextActive: {
    color: t.onPrimary,
  },
  stageScroll: {
    maxHeight: 180,
  },
  doneBtn: {
    marginTop: 8,
    backgroundColor: t.primarySolid,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center' as const,
  },
  doneBtnText: {
    color: t.onPrimary,
    fontSize: 15,
    fontWeight: '700' as const,
  },
});

import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import { KeyboardAvoidingContainer, KeyboardAwareScrollView } from '../../ui/KeyboardAware';

interface LostReasonModalProps {
  visible: boolean;
  title?: string;
  onClose: () => void;
  onSubmit: (reason: string, note?: string) => Promise<void>;
}

const REASONS = [
  { id: 'budget', label: 'Price / Budget Mismatch' },
  { id: 'timing', label: 'Bad Timing / Project Deferred' },
  { id: 'competitor', label: 'Chose Competitor' },
  { id: 'no_response', label: 'Unresponsive / Ghosted' },
  { id: 'not_a_fit', label: 'Requirements Out of Scope' },
  { id: 'unqualified', label: 'Unqualified / No Budget' },
  { id: 'other', label: 'Other Reason' },
];

export const LostReasonModal: React.FC<LostReasonModalProps> = ({
  visible,
  title = 'Mark as Lost',
  onClose,
  onSubmit,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [selectedReason, setSelectedReason] = useState<string>('budget');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await onSubmit(selectedReason, note.trim() || undefined);
      setNote('');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingContainer style={styles.backdrop}>
        <View style={styles.card}>
          <KeyboardAwareScrollView showsVerticalScrollIndicator={false} extraScrollHeight={24} extraBottomPadding={16}>
          <View style={styles.header}>
            <View style={styles.iconContainer}>
              <Ionicons name="alert-circle" size={20} color={theme.rose} />
            </View>
            <View style={styles.headerTextContainer}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.subtitle}>Select the primary reason for tracking</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          <Text style={styles.sectionLabel}>Reason</Text>
          <View style={styles.reasonsList}>
            {REASONS.map((r) => {
              const active = selectedReason === r.id;
              return (
                <TouchableOpacity
                  key={r.id}
                  style={[styles.reasonRow, active ? styles.reasonRowActive : null]}
                  onPress={() => setSelectedReason(r.id)}
                >
                  <Text style={[styles.reasonLabel, active ? styles.reasonLabelActive : null]}>
                    {r.label}
                  </Text>
                  {active ? (
                    <Ionicons name="checkmark-circle" size={16} color={theme.rose} />
                  ) : null}
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>Details (Optional)</Text>
          <TextInput
            style={styles.input}
            placeholder="Additional context or competitor details..."
            placeholderTextColor={theme.textMuted}
            keyboardAppearance={theme.isDark ? 'dark' : 'light'}
            multiline
            numberOfLines={2}
            value={note}
            onChangeText={setNote}
          />

          <View style={styles.footer}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onClose} disabled={saving}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.submitBtn} onPress={handleSubmit} disabled={saving}>
              {saving ? (
                <ActivityIndicator color={theme.onPrimary} size="small" />
              ) : (
                <Text style={styles.submitText}>Confirm</Text>
              )}
            </TouchableOpacity>
          </View>
          </KeyboardAwareScrollView>
        </View>
      </KeyboardAvoidingContainer>
    </Modal>
  );
};

const createStyles = (t: ThemeTokens) => ({
  backdrop: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'center' as const,
    padding: 20,
  },
  card: {
    backgroundColor: t.surfaceElevated,
    borderRadius: 24,
    padding: 20,
    borderWidth: 1,
    borderColor: t.borderStrong,
    shadowColor: t.shadowColor,
    shadowOpacity: t.isDark ? 0.45 : 0.15,
    shadowRadius: 20,
    elevation: 20,
  },
  header: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    marginBottom: 14,
  },
  iconContainer: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: t.roseBg,
    borderWidth: 1,
    borderColor: t.roseBorder,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginRight: 12,
  },
  headerTextContainer: {
    flex: 1,
  },
  title: {
    fontSize: 16,
    fontWeight: '800' as const,
    color: t.text,
  },
  subtitle: {
    fontSize: 12,
    color: t.textMuted,
    marginTop: 2,
  },
  closeBtn: {
    padding: 6,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700' as const,
    textTransform: 'uppercase' as const,
    color: t.textMuted,
    marginBottom: 8,
  },
  reasonsList: {
    marginBottom: 12,
    gap: 5,
  },
  reasonRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
  },
  reasonRowActive: {
    backgroundColor: t.roseBg,
    borderColor: t.roseBorder,
  },
  reasonLabel: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.slate,
  },
  reasonLabelActive: {
    color: t.rose,
    fontWeight: '700' as const,
  },
  input: {
    backgroundColor: t.inputBg,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: t.text,
    minHeight: 50,
    borderWidth: 1,
    borderColor: t.borderStrong,
    marginBottom: 14,
    textAlignVertical: 'top' as const,
  },
  footer: {
    flexDirection: 'row' as const,
    gap: 10,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: t.neutralBg,
    borderWidth: 1,
    borderColor: t.neutralBorder,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  cancelText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.textMuted,
  },
  submitBtn: {
    flex: 2,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: t.roseSolid,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  submitText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.onPrimary,
  },
});

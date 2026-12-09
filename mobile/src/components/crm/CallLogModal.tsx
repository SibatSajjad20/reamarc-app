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
import type { CrmLead } from '../../types/crm';
import { KeyboardAvoidingContainer, KeyboardAwareScrollView } from '../../ui/KeyboardAware';

interface CallLogModalProps {
  visible: boolean;
  lead: CrmLead | null;
  onClose: () => void;
  onLogOutcome: (outcome: string, note?: string) => Promise<void>;
}

const CALL_OUTCOMES: {
  id: string;
  label: string;
  icon: string;
  tone: 'emerald' | 'primary' | 'amber' | 'rose';
}[] = [
  { id: 'connected', label: 'Connected & Interested', icon: 'checkmark-circle', tone: 'emerald' },
  { id: 'voicemail', label: 'Left Voicemail', icon: 'mic-outline', tone: 'primary' },
  { id: 'no_answer', label: 'No Answer / Busy', icon: 'call-outline', tone: 'amber' },
  { id: 'wrong_number', label: 'Wrong Number / Not Interested', icon: 'close-circle', tone: 'rose' },
];

export const CallLogModal: React.FC<CallLogModalProps> = ({
  visible,
  lead,
  onClose,
  onLogOutcome,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [selectedOutcome, setSelectedOutcome] = useState<string>('connected');
  const [customNote, setCustomNote] = useState('');
  const [saving, setSaving] = useState(false);

  if (!lead) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      await onLogOutcome(selectedOutcome, customNote.trim() || undefined);
      setCustomNote('');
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
              <Ionicons name="call" size={20} color={theme.primary} />
            </View>
            <View style={styles.headerTextContainer}>
              <Text style={styles.title}>Log Call Result</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                Call with {lead.name}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          <Text style={styles.sectionLabel}>Call Outcome</Text>
          <View style={styles.outcomesList}>
            {CALL_OUTCOMES.map((o) => {
              const active = selectedOutcome === o.id;
              return (
                <TouchableOpacity
                  key={o.id}
                  style={[styles.outcomeRow, active ? styles.outcomeRowActive : null]}
                  onPress={() => setSelectedOutcome(o.id)}
                >
                  <Ionicons name={o.icon as any} size={18} color={theme[o.tone]} />
                  <Text style={[styles.outcomeLabel, active ? styles.outcomeLabelActive : null]}>
                    {o.label}
                  </Text>
                  {active ? (
                    <Ionicons name="checkmark" size={16} color={theme.primary} style={{ marginLeft: 'auto' }} />
                  ) : null}
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>Call Notes (Optional)</Text>
          <TextInput
            style={styles.input}
            placeholder="Key points discussed, next steps..."
            placeholderTextColor={theme.textMuted}
            keyboardAppearance={theme.isDark ? 'dark' : 'light'}
            multiline
            numberOfLines={2}
            value={customNote}
            onChangeText={setCustomNote}
          />

          <View style={styles.footer}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onClose} disabled={saving}>
              <Text style={styles.cancelText}>Skip</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={saving}>
              {saving ? (
                <ActivityIndicator color={theme.onPrimary} size="small" />
              ) : (
                <Text style={styles.saveText}>Save Call Log</Text>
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
    marginBottom: 16,
  },
  iconContainer: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: t.indigoBg,
    borderWidth: 1,
    borderColor: t.indigoBorder,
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
  outcomesList: {
    marginBottom: 14,
    gap: 6,
  },
  outcomeRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
  },
  outcomeRowActive: {
    backgroundColor: t.indigoBg,
    borderColor: t.indigoBorder,
  },
  outcomeLabel: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.slate,
  },
  outcomeLabelActive: {
    color: t.primary,
    fontWeight: '700' as const,
  },
  input: {
    backgroundColor: t.inputBg,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: t.text,
    minHeight: 56,
    borderWidth: 1,
    borderColor: t.borderStrong,
    marginBottom: 16,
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
  saveBtn: {
    flex: 2,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: t.primarySolid,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  saveText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.onPrimary,
  },
});

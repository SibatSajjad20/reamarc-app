import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import type { CrmDealCreatePayload } from '../../types/crm';
import { KeyboardAvoidingContainer, KeyboardAwareScrollView } from '../../ui/KeyboardAware';

interface DealModalProps {
  visible: boolean;
  leadName?: string;
  onClose: () => void;
  onSubmit: (payload: CrmDealCreatePayload) => Promise<void>;
}

const SERVICES = ['Branding', 'Website', 'Performance Marketing', 'Social Media', 'SEO', 'Other'];

export const DealModal: React.FC<DealModalProps> = ({
  visible,
  leadName,
  onClose,
  onSubmit,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [title, setTitle] = useState('');
  const [service, setService] = useState('Website');
  const [value, setValue] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [billingType, setBillingType] = useState<'one_time' | 'retainer'>('one_time');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    setTitle('');
    setValue('');
    setNotes('');
    setError(null);
    onClose();
  };

  const handleSubmit = async () => {
    const numVal = parseFloat(value.replace(/[^0-9.]/g, ''));
    if (!title.trim()) {
      setError('Deal title is required.');
      return;
    }
    if (isNaN(numVal) || numVal < 0) {
      setError('Enter a valid deal value.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        title: title.trim(),
        service,
        value: numVal,
        currency,
        billing_type: billingType,
        notes: notes.trim() || undefined,
      });
      handleClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to create deal.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <KeyboardAvoidingContainer style={styles.backdrop}>
        <View style={styles.container}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>New Commercial Deal</Text>
              {leadName ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  For {leadName}
                </Text>
              ) : null}
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={handleClose}>
              <Ionicons name="close" size={20} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          {error ? (
            <View style={styles.errorBox}>
              <Ionicons name="alert-circle" size={16} color={theme.rose} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <KeyboardAwareScrollView style={styles.scroll} showsVerticalScrollIndicator={false} extraScrollHeight={40} extraBottomPadding={32}>
            {/* Title */}
            <View style={styles.inputGroup}>
              <Text style={styles.label}>
                Deal Title <Text style={styles.required}>*</Text>
              </Text>
              <TextInput
                style={styles.input}
                placeholder="e.g. Q4 Website Redesign & SEO"
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={title}
                onChangeText={setTitle}
                autoFocus
              />
            </View>

            {/* Value & Currency */}
            <View style={styles.row}>
              <View style={[styles.inputGroup, { flex: 2, marginRight: 8 }]}>
                <Text style={styles.label}>
                  Value <Text style={styles.required}>*</Text>
                </Text>
                <TextInput
                  style={styles.input}
                  placeholder="5000"
                  placeholderTextColor={theme.textMuted}
                  keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                  keyboardType="numeric"
                  value={value}
                  onChangeText={setValue}
                />
              </View>
              <View style={[styles.inputGroup, { flex: 1 }]}>
                <Text style={styles.label}>Currency</Text>
                <View style={styles.currencyToggle}>
                  {['PKR', 'USD'].map((c) => (
                    <TouchableOpacity
                      key={c}
                      style={[styles.currencyBtn, currency === c ? styles.currencyBtnActive : null]}
                      onPress={() => setCurrency(c)}
                    >
                      <Text
                        style={[
                          styles.currencyText,
                          currency === c ? styles.currencyTextActive : null,
                        ]}
                      >
                        {c}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>

            {/* Billing Type */}
            <View style={styles.inputGroup}>
              <Text style={styles.label}>Billing Model</Text>
              <View style={styles.billingToggle}>
                <TouchableOpacity
                  style={[
                    styles.billingBtn,
                    billingType === 'one_time' ? styles.billingBtnActive : null,
                  ]}
                  onPress={() => setBillingType('one_time')}
                >
                  <Text
                    style={[
                      styles.billingText,
                      billingType === 'one_time' ? styles.billingTextActive : null,
                    ]}
                  >
                    One-Time Project
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.billingBtn,
                    billingType === 'retainer' ? styles.billingBtnActive : null,
                  ]}
                  onPress={() => setBillingType('retainer')}
                >
                  <Text
                    style={[
                      styles.billingText,
                      billingType === 'retainer' ? styles.billingTextActive : null,
                    ]}
                  >
                    Monthly Retainer
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Primary Service */}
            <View style={styles.inputGroup}>
              <Text style={styles.label}>Primary Service</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {SERVICES.map((s) => (
                  <TouchableOpacity
                    key={s}
                    style={[styles.chip, service === s ? styles.chipActive : null]}
                    onPress={() => setService(s)}
                  >
                    <Text style={[styles.chipText, service === s ? styles.chipTextActive : null]}>
                      {s}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>

            {/* Notes */}
            <View style={styles.inputGroup}>
              <Text style={styles.label}>Deal Scope / Commercial Notes</Text>
              <TextInput
                style={[styles.input, styles.textArea]}
                placeholder="Deliverables, payment milestones, scope..."
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                multiline
                numberOfLines={3}
                value={notes}
                onChangeText={setNotes}
              />
            </View>
          </KeyboardAwareScrollView>

          <View style={styles.footer}>
            <TouchableOpacity style={styles.cancelBtn} onPress={handleClose} disabled={saving}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.submitBtn, saving ? styles.disabledBtn : null]}
              onPress={handleSubmit}
              disabled={saving}
            >
              {saving ? (
                <ActivityIndicator color={theme.onPrimary} size="small" />
              ) : (
                <Text style={styles.submitText}>Save Deal</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingContainer>
    </Modal>
  );
};

const createStyles = (t: ThemeTokens) => ({
  backdrop: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'flex-end' as const,
  },
  container: {
    backgroundColor: t.surfaceElevated,
    borderTopWidth: 1,
    borderColor: t.borderStrong,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    maxHeight: '85%' as const,
    paddingBottom: Platform.OS === 'ios' ? 34 : 20,
    elevation: 20,
  },
  header: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  title: {
    fontSize: 17,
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
    borderRadius: 20,
    backgroundColor: t.neutralBg,
  },
  errorBox: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    backgroundColor: t.roseBg,
    borderWidth: 1,
    borderColor: t.roseBorder,
    marginHorizontal: 20,
    marginTop: 10,
    padding: 10,
    borderRadius: 12,
  },
  errorText: {
    fontSize: 12,
    color: t.rose,
    fontWeight: '600' as const,
    flex: 1,
  },
  scroll: {
    paddingHorizontal: 20,
    paddingTop: 14,
  },
  inputGroup: {
    marginBottom: 14,
  },
  row: {
    flexDirection: 'row' as const,
  },
  label: {
    fontSize: 12,
    fontWeight: '700' as const,
    color: t.slate,
    marginBottom: 6,
  },
  required: {
    color: t.rose,
  },
  input: {
    backgroundColor: t.inputBg,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    color: t.text,
    borderWidth: 1,
    borderColor: t.borderStrong,
  },
  textArea: {
    minHeight: 65,
    textAlignVertical: 'top' as const,
  },
  currencyToggle: {
    flexDirection: 'row' as const,
    backgroundColor: t.surfaceSunken,
    borderRadius: 12,
    padding: 3,
    borderWidth: 1,
    borderColor: t.border,
  },
  currencyBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center' as const,
    borderRadius: 9,
  },
  currencyBtnActive: {
    backgroundColor: t.card,
    shadowColor: t.shadowColor,
    shadowOpacity: t.isDark ? 0.25 : 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  currencyText: {
    fontSize: 11,
    fontWeight: '700' as const,
    color: t.textMuted,
  },
  currencyTextActive: {
    color: t.text,
  },
  billingToggle: {
    flexDirection: 'row' as const,
    backgroundColor: t.surfaceSunken,
    borderRadius: 12,
    padding: 3,
    borderWidth: 1,
    borderColor: t.border,
    gap: 4,
  },
  billingBtn: {
    flex: 1,
    paddingVertical: 9,
    alignItems: 'center' as const,
    borderRadius: 10,
  },
  billingBtnActive: {
    backgroundColor: t.card,
    shadowColor: t.shadowColor,
    shadowOpacity: t.isDark ? 0.25 : 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  billingText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  billingTextActive: {
    color: t.primary,
    fontWeight: '700' as const,
  },
  chip: {
    backgroundColor: t.surfaceSunken,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginRight: 8,
    borderWidth: 1,
    borderColor: t.border,
  },
  chipActive: {
    backgroundColor: t.indigoBg,
    borderColor: t.indigoBorder,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.slate,
  },
  chipTextActive: {
    color: t.primary,
    fontWeight: '700' as const,
  },
  footer: {
    flexDirection: 'row' as const,
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: t.border,
    gap: 12,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 14,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: t.neutralBg,
    borderWidth: 1,
    borderColor: t.neutralBorder,
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.textMuted,
  },
  submitBtn: {
    flex: 2,
    paddingVertical: 12,
    borderRadius: 14,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: t.primarySolid,
  },
  disabledBtn: {
    opacity: 0.6,
  },
  submitText: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.onPrimary,
  },
});

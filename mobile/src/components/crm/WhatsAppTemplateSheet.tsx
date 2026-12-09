import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import type { CrmTemplate } from '../../types/crm';

interface WhatsAppTemplateSheetProps {
  visible: boolean;
  templates: CrmTemplate[];
  loading?: boolean;
  leadName?: string;
  onClose: () => void;
  onSelect: (templateId: string | null) => void;
}

export const WhatsAppTemplateSheet: React.FC<WhatsAppTemplateSheetProps> = ({
  visible,
  templates,
  loading,
  leadName,
  onClose,
  onSelect,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.handle} />
          <Text style={styles.title}>WhatsApp message</Text>
          <Text style={styles.subtitle}>
            {leadName ? `Choose a template for ${leadName}` : 'Choose a template'}
          </Text>

          {loading ? (
            <ActivityIndicator style={{ marginVertical: 24 }} color={theme.primary} />
          ) : (
            <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false}>
              {templates.map((t) => (
                <TouchableOpacity
                  key={t.id}
                  style={styles.card}
                  onPress={() => onSelect(t.id)}
                >
                  <View style={styles.cardHeader}>
                    <Text style={styles.cardTitle}>{t.name}</Text>
                    {t.is_default ? (
                      <View style={styles.defaultPill}>
                        <Text style={styles.defaultPillText}>Default</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.cardBody} numberOfLines={3}>
                    {t.body}
                  </Text>
                </TouchableOpacity>
              ))}

              <TouchableOpacity style={styles.blankRow} onPress={() => onSelect(null)}>
                <Ionicons name="chatbubble-outline" size={18} color={theme.slate} />
                <Text style={styles.blankText}>Open chat only (no template)</Text>
              </TouchableOpacity>
            </ScrollView>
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
    maxHeight: '75%' as const,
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
    marginBottom: 14,
  },
  scroll: {
    maxHeight: 420,
  },
  card: {
    backgroundColor: t.surfaceSunken,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: t.border,
    marginBottom: 10,
  },
  cardHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    marginBottom: 6,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: t.text,
  },
  defaultPill: {
    backgroundColor: t.indigoBg,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 8,
  },
  defaultPillText: {
    fontSize: 10,
    fontWeight: '700' as const,
    color: t.primary,
  },
  cardBody: {
    fontSize: 13,
    color: t.slate,
    lineHeight: 18,
  },
  blankRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 12,
    marginTop: 4,
  },
  blankText: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: t.slate,
  },
});

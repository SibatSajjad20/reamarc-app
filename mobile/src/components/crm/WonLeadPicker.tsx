import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import { crmApi } from '../../lib/crmApi';
import type { CrmLead } from '../../types/crm';
import { KeyboardAvoidingContainer } from '../../ui/KeyboardAware';

interface WonLeadPickerProps {
  visible: boolean;
  onClose: () => void;
  onSelect: (lead: CrmLead) => void;
}

export const WonLeadPicker: React.FC<WonLeadPickerProps> = ({ visible, onClose, onSelect }) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setDebounced('');
      return;
    }
    const timer = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query, visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    crmApi
      .listLeads({ outcome: 'won', search: debounced || undefined, limit: 50 })
      .then((res) => {
        if (cancelled) return;
        const won = (res.items || []).filter((lead) => lead.outcome === 'won');
        setLeads(won);
        setTotal(res.total ?? won.length);
      })
      .catch((err: { message?: string }) => {
        if (cancelled) return;
        setLeads([]);
        setError(err?.message || 'Could not load won leads.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, debounced]);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingContainer style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>New deal</Text>
              <Text style={styles.subtitle}>Choose a lead that has been marked won.</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={22} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          <View style={styles.searchBox}>
            <Ionicons name="search" size={16} color={theme.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search won leads"
              placeholderTextColor={theme.textMuted}
              keyboardAppearance={theme.isDark ? 'dark' : 'light'}
              style={styles.searchInput}
              autoCorrect={false}
            />
          </View>

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={theme.primary} />
            </View>
          ) : error ? (
            <View style={styles.center}>
              <Text style={styles.error}>{error}</Text>
            </View>
          ) : (
            <FlatList
              data={leads}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={leads.length === 0 ? styles.emptyList : undefined}
              ListEmptyComponent={
                <Text style={styles.empty}>
                  {debounced
                    ? 'No won leads match that search.'
                    : 'No won leads yet. Mark a lead as won, then create the deal.'}
                </Text>
              }
              ListFooterComponent={
                total > leads.length ? (
                  <Text style={styles.footer}>Showing {leads.length} of {total}. Search to narrow the list.</Text>
                ) : undefined
              }
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.row}
                  onPress={() => {
                    if (item.outcome !== 'won') return;
                    onSelect(item);
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.name}>{item.name}</Text>
                    <Text style={styles.meta} numberOfLines={1}>
                      {[item.company, item.email].filter(Boolean).join(' · ') || 'Won lead'}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </TouchableOpacity>
              )}
            />
          )}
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
  sheet: {
    backgroundColor: t.surfaceElevated,
    borderTopWidth: 1,
    borderColor: t.borderStrong,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    maxHeight: '80%' as const,
    minHeight: 360,
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 12,
    gap: 12,
  },
  title: {
    fontSize: 18,
    fontWeight: '800' as const,
    color: t.text,
  },
  subtitle: {
    marginTop: 2,
    fontSize: 12,
    color: t.textMuted,
  },
  searchBox: {
    marginHorizontal: 20,
    marginBottom: 8,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 42,
    backgroundColor: t.inputBg,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: t.text,
  },
  center: {
    paddingVertical: 36,
    alignItems: 'center' as const,
  },
  error: {
    color: t.rose,
    fontSize: 13,
    textAlign: 'center' as const,
    paddingHorizontal: 24,
  },
  emptyList: {
    flexGrow: 1,
    justifyContent: 'center' as const,
    paddingHorizontal: 24,
  },
  empty: {
    textAlign: 'center' as const,
    color: t.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: t.borderSubtle,
  },
  name: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.text,
  },
  meta: {
    marginTop: 2,
    fontSize: 12,
    color: t.textMuted,
  },
  footer: {
    padding: 16,
    textAlign: 'center' as const,
    fontSize: 11,
    color: t.textMuted,
  },
});

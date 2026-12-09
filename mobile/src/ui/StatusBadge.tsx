import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme';

export function StatusBadge({
  status,
  clarified,
}: {
  status?: string | null;
  clarified?: boolean;
}) {
  const theme = useTheme();
  const value = String(status || 'pending').toLowerCase();
  const tone =
    clarified && value === 'pending'
      ? { bg: theme.emeraldBg, border: theme.emeraldBorder, fg: theme.emerald, label: 'Clarified' }
      : value === 'approved'
        ? { bg: theme.emeraldBg, border: theme.emeraldBorder, fg: theme.emerald, label: 'Approved' }
        : value === 'rejected'
          ? { bg: theme.roseBg, border: theme.roseBorder, fg: theme.rose, label: 'Rejected' }
          : value === 'appealed'
            ? { bg: theme.violetBg, border: theme.violetBorder, fg: theme.violet, label: 'Appealed' }
            : value === 'needs_info'
              ? { bg: theme.infoBg, border: theme.infoBorder, fg: theme.info, label: 'Needs Info' }
              : value === 'cancelled'
                ? { bg: theme.neutralBg, border: theme.neutralBorder, fg: theme.textMuted, label: 'Cancelled' }
                : { bg: theme.amberBg, border: theme.amberBorder, fg: theme.amber, label: 'Pending' };

  return (
    <View
      style={[
        styles.badge,
        {
          backgroundColor: tone.bg,
          borderColor: theme.isDark ? tone.border : 'transparent',
          borderWidth: theme.isDark ? 1 : 0,
        },
      ]}
    >
      <Text style={[styles.text, { color: tone.fg }]}>{tone.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  text: { fontSize: 11, fontWeight: '600' },
});

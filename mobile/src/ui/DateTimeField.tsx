import React, { useMemo, useState } from 'react';
import { Modal, Platform, Pressable, Text, View } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Ionicons } from '@expo/vector-icons';
import { type ThemeTokens, useTheme, useThemedStyles } from '../theme';
import { formatDisplayDate, formatTime } from './format';

function parseDate(iso: string) {
  if (!iso) return new Date();
  const parts = iso.split('-').map(Number);
  if (parts.length === 3 && parts.every((n) => !isNaN(n))) {
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  }
  return new Date();
}

function parseTime(hhmm: string) {
  const d = new Date();
  if (!hhmm) {
    d.setHours(9, 30, 0, 0);
    return d;
  }
  const [h, m] = hhmm.split(':').map(Number);
  d.setHours(!isNaN(h) ? h : 9, !isNaN(m) ? m : 30, 0, 0);
  return d;
}

function toIsoDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toHhmm(d: Date) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function DateField({
  label,
  value,
  onChange,
  minimumDate,
  maximumDate,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  minimumDate?: Date;
  maximumDate?: Date;
}) {
  return (
    <PickerField
      label={label}
      display={formatDisplayDate(value)}
      icon="calendar-outline"
      mode="date"
      date={parseDate(value)}
      onChange={(d) => onChange(toIsoDate(d))}
      minimumDate={minimumDate}
      maximumDate={maximumDate}
    />
  );
}

export function TimeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <PickerField
      label={label}
      display={formatTime(value)}
      icon="time-outline"
      mode="time"
      date={parseTime(value)}
      onChange={(d) => onChange(toHhmm(d))}
    />
  );
}

function PickerField({
  label,
  display,
  icon,
  mode,
  date,
  onChange,
  minimumDate,
  maximumDate,
}: {
  label: string;
  display: string;
  icon: keyof typeof Ionicons.glyphMap;
  mode: 'date' | 'time';
  date: Date;
  onChange: (next: Date) => void;
  minimumDate?: Date;
  maximumDate?: Date;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(date);
  const value = useMemo(() => date, [date]);

  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <Pressable
        onPress={() => {
          setDraft(value);
          setOpen(true);
        }}
        style={styles.field}
      >
        <Ionicons name={icon} size={18} color={theme.primary} />
        <Text style={styles.value}>{display}</Text>
      </Pressable>
      {open && Platform.OS === 'android' ? (
        <DateTimePicker
          value={value}
          mode={mode}
          display="default"
          themeVariant={theme.isDark ? 'dark' : 'light'}
          minimumDate={minimumDate}
          maximumDate={maximumDate}
          onChange={(_, selected) => {
            setOpen(false);
            if (selected) onChange(selected);
          }}
        />
      ) : null}
      {Platform.OS === 'ios' ? (
        <Modal visible={open} transparent animationType="slide">
          <Pressable style={styles.backdrop} onPress={() => setOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>{label}</Text>
              <Pressable
                style={styles.doneBtn}
                onPress={() => {
                  onChange(draft);
                  setOpen(false);
                }}
              >
                <Text style={styles.done}>Done</Text>
              </Pressable>
            </View>
            <View style={mode === 'date' ? styles.datePickerBox : styles.timePickerBox}>
              <DateTimePicker
                value={draft}
                mode={mode}
                display={mode === 'date' ? 'inline' : 'spinner'}
                minimumDate={minimumDate}
                maximumDate={maximumDate}
                textColor={theme.text}
                themeVariant={theme.isDark ? 'dark' : 'light'}
                accentColor={theme.primary}
                style={mode === 'date' ? styles.inlineDatePicker : styles.spinnerTimePicker}
                onChange={(_, selected) => {
                  if (selected) setDraft(selected);
                }}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

const createStyles = (t: ThemeTokens) => ({
  wrap: { marginBottom: 12 },
  label: { fontSize: 12, fontWeight: '700' as const, color: t.slate, marginBottom: 6 },
  field: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 10,
    backgroundColor: t.inputBg,
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 14,
  },
  value: { color: t.text, fontWeight: '700' as const, fontSize: 15 },
  backdrop: { flex: 1, backgroundColor: t.overlay },
  sheet: {
    backgroundColor: t.surfaceElevated,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: t.isDark ? 1 : 0,
    borderColor: t.borderStrong,
    paddingBottom: 32,
    shadowColor: t.shadowColor,
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: t.isDark ? 0.4 : 0.1,
    shadowRadius: 12,
    elevation: 8,
  },
  sheetHead: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  sheetTitle: { fontWeight: '800' as const, color: t.text, fontSize: 16 },
  doneBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: t.indigoBg,
    borderWidth: t.isDark ? 1 : 0,
    borderColor: t.indigoBorder,
  },
  done: { color: t.primary, fontWeight: '800' as const, fontSize: 14 },
  datePickerBox: {
    paddingHorizontal: 16,
    paddingTop: 8,
    backgroundColor: t.surfaceElevated,
    minHeight: 320,
    justifyContent: 'center' as const,
  },
  inlineDatePicker: {
    height: 320,
    width: '100%' as const,
    backgroundColor: t.surfaceElevated,
  },
  timePickerBox: {
    height: 216,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    backgroundColor: t.surfaceElevated,
  },
  spinnerTimePicker: {
    height: 216,
    width: '100%' as const,
    backgroundColor: t.surfaceElevated,
  },
});

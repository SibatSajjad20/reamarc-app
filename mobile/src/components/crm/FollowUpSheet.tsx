import React, { useEffect, useMemo, useState } from 'react';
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
import { formatFollowUp } from '../../ui/format';

interface FollowUpSheetProps {
  visible: boolean;
  currentFollowUp?: string | null;
  onClose: () => void;
  onSave: (iso: string | null) => Promise<void>;
}

function atLocalHour(daysFromNow: number, hour = 10, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

const TIME_OPTIONS = [
  { label: '09:00 AM', hour: 9, minute: 0 },
  { label: '10:00 AM', hour: 10, minute: 0 },
  { label: '11:30 AM', hour: 11, minute: 30 },
  { label: '02:00 PM', hour: 14, minute: 0 },
  { label: '03:30 PM', hour: 15, minute: 30 },
  { label: '05:00 PM', hour: 17, minute: 0 },
  { label: '06:00 PM', hour: 18, minute: 0 },
];

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const WEEKDAY_NAMES = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

export const FollowUpSheet: React.FC<FollowUpSheetProps> = ({
  visible,
  currentFollowUp,
  onClose,
  onSave,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [saving, setSaving] = useState(false);

  // Selected date state
  const [selectedDate, setSelectedDate] = useState<Date>(() => atLocalHour(1, 10, 0));
  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth());

  // Reset or initialize state when sheet opens
  useEffect(() => {
    if (visible) {
      setSaving(false);
      const initial =
        currentFollowUp && new Date(currentFollowUp).getTime() > Date.now()
          ? new Date(currentFollowUp)
          : atLocalHour(1, 10, 0);
      setSelectedDate(initial);
      setViewYear(initial.getFullYear());
      setViewMonth(initial.getMonth());
    }
  }, [visible, currentFollowUp]);

  const runSave = async (iso: string | null) => {
    setSaving(true);
    try {
      await onSave(iso);
      onClose();
    } catch {
      // Error handling managed in onSave
    } finally {
      setSaving(false);
    }
  };

  // Calendar calculations
  const now = useMemo(() => new Date(), []);
  const isCurrentMonthOrPast = useMemo(() => {
    return (
      viewYear < now.getFullYear() ||
      (viewYear === now.getFullYear() && viewMonth <= now.getMonth())
    );
  }, [viewYear, viewMonth, now]);

  const prevMonth = () => {
    if (isCurrentMonthOrPast) return;
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const daysInMonth = useMemo(() => {
    const firstDayOfWeek = new Date(viewYear, viewMonth, 1).getDay();
    const totalDays = new Date(viewYear, viewMonth + 1, 0).getDate();
    const blanks: (number | null)[] = Array.from({ length: firstDayOfWeek }, () => null);
    const days: (number | null)[] = Array.from({ length: totalDays }, (_, i) => i + 1);
    return [...blanks, ...days];
  }, [viewYear, viewMonth]);

  const handleSelectDay = (day: number) => {
    const next = new Date(
      viewYear,
      viewMonth,
      day,
      selectedDate.getHours(),
      selectedDate.getMinutes(),
      0
    );
    setSelectedDate(next);
  };

  const handleSelectTime = (hour: number, minute: number) => {
    const next = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth(),
      selectedDate.getDate(),
      hour,
      minute,
      0
    );
    setSelectedDate(next);
  };

  const adjustMinutes = (deltaMinutes: number) => {
    const next = new Date(selectedDate.getTime() + deltaMinutes * 60000);
    if (next.getTime() < Date.now()) return;
    setSelectedDate(next);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.handle} />

          <View style={styles.headerRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Set follow-up</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                {currentFollowUp
                  ? `Current: ${formatFollowUp(currentFollowUp)}`
                  : 'Remind yourself to reach out again'}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.closeIconBtn}
              onPress={onClose}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close" size={20} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.calendarContainer}>
                {/* Month / Year Bar */}
                <View style={styles.monthHeader}>
                  <TouchableOpacity
                    style={[
                      styles.monthNavBtn,
                      isCurrentMonthOrPast ? styles.monthNavBtnDisabled : null,
                    ]}
                    disabled={isCurrentMonthOrPast}
                    onPress={prevMonth}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons
                      name="chevron-back"
                      size={18}
                      color={isCurrentMonthOrPast ? theme.textSubtle : theme.text}
                    />
                  </TouchableOpacity>

                  <Text style={styles.monthTitle}>
                    {MONTH_NAMES[viewMonth]} {viewYear}
                  </Text>

                  <TouchableOpacity
                    style={styles.monthNavBtn}
                    onPress={nextMonth}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="chevron-forward" size={18} color={theme.text} />
                  </TouchableOpacity>
                </View>

                {/* Day-of-week headers */}
                <View style={styles.weekdayRow}>
                  {WEEKDAY_NAMES.map((d, i) => (
                    <Text key={i} style={styles.weekdayText}>
                      {d}
                    </Text>
                  ))}
                </View>

                {/* Days Grid */}
                <View style={styles.daysGrid}>
                  {daysInMonth.map((day, idx) => {
                    if (day === null) {
                      return <View key={`blank-${idx}`} style={styles.dayCell} />;
                    }

                    const isPast =
                      new Date(viewYear, viewMonth, day, 23, 59, 59).getTime() < Date.now();
                    const isToday =
                      viewYear === now.getFullYear() &&
                      viewMonth === now.getMonth() &&
                      day === now.getDate();
                    const isSelected =
                      viewYear === selectedDate.getFullYear() &&
                      viewMonth === selectedDate.getMonth() &&
                      day === selectedDate.getDate();

                    return (
                      <TouchableOpacity
                        key={`day-${day}`}
                        style={[
                          styles.dayCell,
                          isSelected ? styles.dayCellSelected : null,
                          isToday && !isSelected ? styles.dayCellToday : null,
                        ]}
                        disabled={isPast || saving}
                        onPress={() => handleSelectDay(day)}
                      >
                        <Text
                          style={[
                            styles.dayText,
                            isPast ? styles.dayTextDisabled : null,
                            isToday && !isSelected ? styles.dayTextToday : null,
                            isSelected ? styles.dayTextSelected : null,
                          ]}
                        >
                          {day}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Time Selection */}
                <View style={styles.timeSection}>
                  <View style={styles.timeHeaderRow}>
                    <Text style={styles.timeSectionTitle}>Select Time</Text>
                    <View style={styles.stepperRow}>
                      <TouchableOpacity
                        style={styles.stepperBtn}
                        onPress={() => adjustMinutes(-30)}
                        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                      >
                        <Text style={styles.stepperBtnText}>-30m</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.stepperBtn}
                        onPress={() => adjustMinutes(30)}
                        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                      >
                        <Text style={styles.stepperBtnText}>+30m</Text>
                      </TouchableOpacity>
                    </View>
                  </View>

                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.timeScroll}
                  >
                    <View style={styles.timeChipsRow}>
                      {TIME_OPTIONS.map((opt, i) => {
                        const isTimeSelected =
                          selectedDate.getHours() === opt.hour &&
                          selectedDate.getMinutes() === opt.minute;
                        return (
                          <TouchableOpacity
                            key={i}
                            style={[
                              styles.timeChip,
                              isTimeSelected ? styles.timeChipSelected : null,
                            ]}
                            disabled={saving}
                            onPress={() => handleSelectTime(opt.hour, opt.minute)}
                          >
                            <Text
                              style={[
                                styles.timeChipText,
                                isTimeSelected ? styles.timeChipTextSelected : null,
                              ]}
                            >
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </ScrollView>
                </View>

                {/* Selected Date Summary Banner */}
                <View style={styles.summaryBanner}>
                  <Ionicons name="time" size={16} color={theme.emerald} />
                  <Text style={styles.summaryBannerText}>
                    {selectedDate.toLocaleDateString(undefined, {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}{' '}
                    at{' '}
                    {selectedDate.toLocaleTimeString(undefined, {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </Text>
                </View>

                {/* Save CTA Button */}
                <TouchableOpacity
                  style={[styles.saveBtn, saving ? styles.disabledBtn : null]}
                  disabled={saving}
                  onPress={() => runSave(selectedDate.toISOString())}
                >
                  {saving ? (
                    <ActivityIndicator color={theme.onPrimary} size="small" />
                  ) : (
                    <>
                      <Ionicons name="checkmark-circle" size={18} color={theme.onPrimary} />
                      <Text style={styles.saveBtnText}>Save Follow-up</Text>
                    </>
                  )}
                </TouchableOpacity>

                {currentFollowUp ? (
                  <TouchableOpacity
                    style={styles.clearBtn}
                    disabled={saving}
                    onPress={() => runSave(null)}
                  >
                    <Text style={styles.clearBtnText}>Clear follow-up</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
          </ScrollView>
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
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 28,
    maxHeight: '90%' as const,
  },
  handle: {
    alignSelf: 'center' as const,
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: t.borderStrong,
    marginBottom: 12,
  },
  headerRow: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    justifyContent: 'space-between' as const,
    marginBottom: 14,
  },
  title: {
    fontSize: 18,
    fontWeight: '700' as const,
    color: t.text,
  },
  subtitle: {
    fontSize: 12,
    color: t.textMuted,
    marginTop: 2,
  },
  closeIconBtn: {
    padding: 4,
    borderRadius: 8,
    backgroundColor: t.neutralBg,
  },
  scroll: {
    maxHeight: 460,
  },
  scrollContent: {
    paddingBottom: 8,
  },
  calendarContainer: {
    gap: 10,
  },
  monthHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  monthTitle: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: t.text,
  },
  monthNavBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  monthNavBtnDisabled: {
    opacity: 0.4,
  },
  weekdayRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-around' as const,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  weekdayText: {
    width: 36,
    textAlign: 'center' as const,
    fontSize: 11,
    fontWeight: '700' as const,
    color: t.textMuted,
  },
  daysGrid: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    justifyContent: 'space-around' as const,
    rowGap: 4,
  },
  dayCell: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  dayCellToday: {
    borderWidth: 1.5,
    borderColor: t.primary,
  },
  dayCellSelected: {
    backgroundColor: t.primarySolid,
  },
  dayText: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.text,
  },
  dayTextDisabled: {
    color: t.textSubtle,
    opacity: 0.45,
  },
  dayTextToday: {
    color: t.primary,
    fontWeight: '800' as const,
  },
  dayTextSelected: {
    color: t.onPrimary,
    fontWeight: '800' as const,
  },
  timeSection: {
    marginTop: 6,
    gap: 6,
  },
  timeHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
  },
  timeSectionTitle: {
    fontSize: 12,
    fontWeight: '700' as const,
    color: t.slate,
  },
  stepperRow: {
    flexDirection: 'row' as const,
    gap: 6,
  },
  stepperBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
  },
  stepperBtnText: {
    fontSize: 10,
    fontWeight: '700' as const,
    color: t.slate,
  },
  timeScroll: {
    flexGrow: 0,
  },
  timeChipsRow: {
    flexDirection: 'row' as const,
    gap: 6,
    paddingVertical: 2,
  },
  timeChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
  },
  timeChipSelected: {
    backgroundColor: t.indigoBg,
    borderColor: t.indigoBorder,
  },
  timeChipText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.slate,
  },
  timeChipTextSelected: {
    color: t.primary,
    fontWeight: '700' as const,
  },
  summaryBanner: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    backgroundColor: t.emeraldBg,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
    marginTop: 4,
  },
  summaryBannerText: {
    fontSize: 13,
    fontWeight: '700' as const,
    color: t.emeraldText,
  },
  saveBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    backgroundColor: t.primarySolid,
    paddingVertical: 13,
    borderRadius: 14,
    marginTop: 6,
  },
  disabledBtn: {
    opacity: 0.6,
  },
  saveBtnText: {
    color: t.onPrimary,
    fontSize: 14,
    fontWeight: '700' as const,
  },
  clearBtn: {
    alignItems: 'center' as const,
    paddingVertical: 8,
  },
  clearBtnText: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.rose,
  },
});


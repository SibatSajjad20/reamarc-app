import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Redirect, useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as Location from 'expo-location';
import * as LocalAuthentication from 'expo-local-authentication';
import NetInfo from '@react-native-community/netinfo';
import { api } from '../../src/lib/api';
import {
  getCachedMatrix,
  getCachedPunchToday,
  isAttendanceCacheStale,
  setCachedMatrix,
  setCachedPunchToday,
} from '../../src/lib/attendanceCache';
import { classifyGpsFix, gpsFieldsForPunch, haversineMeters, shouldAcceptLiveSample } from '../../src/lib/geo';
import { isAdmin, isAttendanceTracked, canAccessDailyLog, canAccessTasks } from '../../src/lib/roles';
import { resolveTabs } from '../../src/lib/tabResolver';
import { ModuleShortcutGrid, ScreenGreeting } from '../../src/components/HomeChrome';
import { useAuth } from '../../src/context/AuthContext';
import { type ThemeTokens, useTheme, useThemedStyles } from '../../src/theme';
import { Avatar } from '../../src/ui/Avatar';
import { HomeScreenSkeleton, OverviewAttendanceSkeleton } from '../../src/ui/Skeleton';
import { formatDisplayDate, formatTime, prettyRole } from '../../src/ui/format';
import { FadeIn, SuccessBurst } from '../../src/ui/motion';
import { getModuleCache, setModuleCache } from '../../src/lib/moduleCache';
import { homeCountsFromStageCounts, listTasks, type HomeTaskCounts } from '../../src/lib/tasks';
import {
  computeCheckoutGateType,
  CheckoutGateType,
  formatNowHhMm,
  LOG_GAP_MATCH_HOURS,
  provisionalNetWorkHours,
  signedLogGapHours,
} from '../../src/lib/liveNetWorkHours';

const OVERVIEW_SETTLE_MS = 400;
const OVERVIEW_POLL_MS = 45_000;
const GPS_FRESH_MS = 20_000;
const GPS_SATELLITE_WAIT_MS = 12_000;
const GPS_OFFICE_NETWORK_WAIT_MS = 8_000;
const GPS_FALLBACK_MS = 8_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

type TodayPayload = {
  record: {
    check_in?: string | null;
    punch_in?: string | null;
    check_out?: string | null;
    punch_out?: string | null;
    status?: string;
    work_duration_formatted?: string;
    break_minutes?: number;
    late_minutes?: number;
    is_late?: boolean;
    is_short_leave?: boolean;
  } | null;
  shift: {
    name: string;
    start_time: string;
    end_time: string;
    shift_type?: string;
    break_duration_minutes?: number;
    break_start_time?: string | null;
    break_end_time?: string | null;
    is_night_shift?: boolean;
    expected_hours?: number;
    overtime_buffer_minutes?: number;
    undertime_buffer_minutes?: number;
  };
  is_wfh_approved: boolean;
  can_punch_in?: boolean;
  can_punch_out?: boolean;
  office_latitude?: number;
  office_longitude?: number;
  geofence_radius_meters?: number;
  is_ip_verified?: boolean;
  enforce_ip_whitelist?: boolean;
  shift_ended?: boolean;
  checkout_gate?: { type?: string; shift_end?: string; message?: string | null };
  is_off_day?: boolean;
  off_day_kind?: string | null;
  off_day_label?: string | null;
};

type DayTargetPayload = {
  expected_hours: number;
  worked_hours: number;
  logged_hours: number;
  remaining_hours: number;
  has_checkin: boolean;
  has_checkout: boolean;
  status: string;
  time_at_work_hours?: number;
  shift_start?: string;
  shift_end?: string;
  break_duration_minutes?: number;
  break_start_time?: string | null;
  break_end_time?: string | null;
  is_night_shift?: boolean;
  count_from_actual_check_in?: boolean;
};

function formatHoursAndMinutes(hours: number): string {
  if (!hours || hours <= 0) return '0m';
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function formatOnShiftNet(hours: number): string {
  const totalMins = Math.max(0, Math.round(hours * 60));
  const hh = String(Math.floor(totalMins / 60)).padStart(2, '0');
  const mm = String(totalMins % 60).padStart(2, '0');
  return `${hh}h : ${mm}m`;
}

function scheduledBreakMinutes(today: TodayPayload | null): number {
  const kind = `${today?.shift?.shift_type || ''} ${today?.shift?.name || ''}`.toLowerCase();
  if (kind.includes('afternoon')) return 0;
  const fromShift = today?.shift?.break_duration_minutes;
  if (typeof fromShift === 'number' && Number.isFinite(fromShift)) {
    return Math.max(0, fromShift);
  }
  const fromRecord = today?.record?.break_minutes;
  if (typeof fromRecord === 'number' && Number.isFinite(fromRecord)) {
    return Math.max(0, fromRecord);
  }
  if (kind.includes('night') || kind.includes('hr') || kind.includes('standard')) return 60;
  return 0;
}

type Fix = {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: string;
  mocked: boolean;
  distance: number;
  quality: ReturnType<typeof classifyGpsFix>;
};

function PunchScreen() {
  const { user, deviceUuid } = useAuth();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const layout = useMemo(() => resolveTabs(user), [user]);
  const punchCached = getCachedPunchToday();
  const [today, setToday] = useState<TodayPayload | null>(
    () => (punchCached?.data.today as TodayPayload | null) ?? null,
  );
  const [dayTarget, setDayTarget] = useState<DayTargetPayload | null>(
    () => (punchCached?.data.dayTarget as DayTargetPayload | null) ?? null,
  );
  const [fix, setFix] = useState<Fix | null>(null);
  const [online, setOnline] = useState(true);
  const [onWifi, setOnWifi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [punchSuccess, setPunchSuccess] = useState(false);
  const [error, setError] = useState('');
  const [nowTick, setNowTick] = useState(Date.now());
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonGateType, setReasonGateType] = useState<CheckoutGateType | null>(null);
  const [gateMessage, setGateMessage] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(() => !punchCached);
  const pulse = useRef(new Animated.Value(1)).current;
  const didBlurRef = useRef(false);
  const gpsFixRef = useRef<Fix | null>(null);
  const punchingRef = useRef(false);

  const load = useCallback(async (opts: { soft?: boolean } = {}) => {
    if (!isAttendanceTracked(user)) {
      setInitialLoading(false);
      return null as any;
    }
    const { soft = false } = opts;
    const cached = getCachedPunchToday();
    if (cached && soft && !isAttendanceCacheStale(cached, todayIso())) {
      setToday(cached.data.today as TodayPayload);
      setDayTarget((cached.data.dayTarget as DayTargetPayload | null) ?? null);
      setInitialLoading(false);
      return cached.data.today as TodayPayload;
    }
    try {
      const [data, target] = await Promise.all([
        api<TodayPayload>('/attendance/today').catch(() => null),
        api<DayTargetPayload>('/daily-log/day-target').catch(() => null),
      ]);
      if (data) setToday(data);
      if (target) setDayTarget(target);
      if (data) setCachedPunchToday(data, target);
      setInitialLoading(false);
      return data;
    } catch (err: any) {
      if (cached) {
        setToday(cached.data.today as TodayPayload);
        setDayTarget((cached.data.dayTarget as DayTargetPayload | null) ?? null);
        setInitialLoading(false);
        return cached.data.today as TodayPayload;
      }
      throw err;
    }
  }, [user]);

  const positionToFix = useCallback((pos: Location.LocationObject, payload: TodayPayload | null): Fix => {
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const accuracy = pos.coords.accuracy ?? 999;
    const mocked = Boolean((pos as { mocked?: boolean }).mocked || (pos.coords as { mocked?: boolean }).mocked);
    const officeLat = payload?.office_latitude ?? 33.52062764084008;
    const officeLng = payload?.office_longitude ?? 73.09183393441234;
    const radius = payload?.geofence_radius_meters ?? 500;
    const distance = haversineMeters(lat, lng, officeLat, officeLng);
    return {
      lat,
      lng,
      accuracy,
      capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
      mocked,
      distance,
      quality: classifyGpsFix(distance, accuracy, radius),
    };
  }, []);

  const applyGpsFix = useCallback((next: Fix) => {
    gpsFixRef.current = next;
    setFix(next);
    return next;
  }, []);

  const captureGps = useCallback(async (
    payload: TodayPayload | null,
    opts: { allowCached?: boolean; required?: boolean } = {},
  ) => {
    const { allowCached = true, required = false } = opts;
    const cached = gpsFixRef.current;
    if (allowCached && cached?.quality === 'in_range') {
      const age = Date.now() - Date.parse(cached.capturedAt);
      if (Number.isFinite(age) && age >= 0 && age < GPS_FRESH_MS) {
        return cached;
      }
    }

    const existing = await Location.getForegroundPermissionsAsync();
    let status = existing.status;
    if (status !== 'granted') {
      const asked = await Location.requestForegroundPermissionsAsync();
      status = asked.status;
    }
    if (status !== 'granted') {
      if (required) setError('Location permission is required to punch.');
      return null;
    }

    const officeNetwork = Boolean(payload?.is_ip_verified) || Boolean(payload?.is_wfh_approved);
    const waitMs = officeNetwork ? GPS_OFFICE_NETWORK_WAIT_MS : GPS_SATELLITE_WAIT_MS;

    const readSatelliteFix = () => new Promise<Location.LocationObject | null>((resolve, reject) => {
      let subscription: Location.LocationSubscription | null = null;
      let best: Location.LocationObject | null = null;
      let settled = false;
      const finish = (value: Location.LocationObject | null, err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        subscription?.remove();
        if (err) reject(err);
        else resolve(value);
      };
      const timer = setTimeout(() => finish(best), waitMs);
      Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Highest,
          timeInterval: 1000,
          distanceInterval: 0,
        },
        (pos) => {
          const next = positionToFix(pos, payload);
          if (shouldAcceptLiveSample(next.quality, next.accuracy)) {
            finish(pos);
            return;
          }
          const bestAccuracy = best?.coords.accuracy ?? Number.POSITIVE_INFINITY;
          const nextAccuracy = pos.coords.accuracy ?? Number.POSITIVE_INFINITY;
          if (nextAccuracy < bestAccuracy) best = pos;
        },
      ).then((sub) => {
        if (settled) sub.remove();
        else subscription = sub;
      }).catch((err) => finish(null, err));
    });

    try {
      const live = await readSatelliteFix();
      if (live) return applyGpsFix(positionToFix(live, payload));
    } catch {
      /* one direct high-accuracy read below */
    }

    try {
      const pos = await withTimeout(
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
        GPS_FALLBACK_MS,
        'gps-timeout',
      );
      return applyGpsFix(positionToFix(pos, payload));
    } catch {
      if (required) setError('Could not read GPS. Step near a window and try again.');
      return null;
    }
  }, [applyGpsFix, positionToFix]);

  useEffect(() => {
    const unsub = NetInfo.addEventListener((state) => {
      setOnline(Boolean(state.isConnected));
      setOnWifi(state.type === 'wifi');
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await load();
        if (alive && !data?.is_off_day) {
          await captureGps(data, {
            required: !data?.is_wfh_approved && !data?.is_ip_verified,
          });
        }
      } catch (err: any) {
        if (alive) setError(err.message || 'Could not load today');
      } finally {
        if (alive) setInitialLoading(false);
      }
    })();
    const poll = setInterval(() => {
      load({ soft: true }).catch(() => undefined);
    }, OVERVIEW_POLL_MS);
    const tick = setInterval(() => setNowTick(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load, captureGps]);

  useFocusEffect(
    useCallback(() => {
      if (!didBlurRef.current) {
        return () => {
          didBlurRef.current = true;
        };
      }
      void load({ soft: true }).catch(() => undefined);
      return () => {
        didBlurRef.current = true;
      };
    }, [load]),
  );

  const cin = today?.record?.check_in || today?.record?.punch_in || null;
  const cout = today?.record?.check_out || today?.record?.punch_out || null;
  const isOffDay = Boolean(today?.is_off_day);
  const offDayLabel = today?.off_day_label || 'Official rest day';
  const isWfh = Boolean(today?.is_wfh_approved);
  const canIn = Boolean(today?.can_punch_in) && !cin && !isOffDay;
  const canOut = Boolean(today?.can_punch_out) && Boolean(cin) && !cout && !isOffDay;

  useEffect(() => {
    if (!canOut) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.06, duration: 900, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 900, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [canOut, pulse]);

  const gpsOk = isWfh || fix?.quality === 'in_range';
  const ipRequired = today?.enforce_ip_whitelist !== false;
  const wifiOk =
    isWfh ||
    !ipRequired ||
    Boolean(today?.is_ip_verified) ||
    (onWifi && gpsOk);
  const lateMinutes = today?.record?.late_minutes || 0;
  const isLate = Boolean(today?.record?.is_late || lateMinutes > 0);
  const breakMins = scheduledBreakMinutes(today);

  const loggedHours = dayTarget?.logged_hours ?? 0;
  const workedHours = dayTarget?.worked_hours ?? 0;

  const netShiftOpts = useMemo(() => {
    const unpaid =
      dayTarget?.break_duration_minutes ??
      today?.shift?.break_duration_minutes ??
      scheduledBreakMinutes(today);
    const kind = `${today?.shift?.shift_type || ''} ${today?.shift?.name || ''}`.toLowerCase();
    const isNight =
      Boolean(dayTarget?.is_night_shift) ||
      Boolean(today?.shift?.is_night_shift) ||
      kind.includes('night');
    let breakStart = dayTarget?.break_start_time ?? today?.shift?.break_start_time ?? null;
    let breakEnd = dayTarget?.break_end_time ?? today?.shift?.break_end_time ?? null;
    // Sensible defaults when API/cache omits explicit window but duration is set.
    if (unpaid > 0 && !breakStart && !breakEnd) {
      if (isNight) {
        breakStart = '01:00';
        breakEnd = '02:00';
      } else if (!kind.includes('afternoon')) {
        breakStart = '13:00';
        breakEnd = '14:00';
      }
    }
    return {
      shiftStart: dayTarget?.shift_start || today?.shift?.start_time || '09:30',
      shiftEnd: dayTarget?.shift_end || today?.shift?.end_time || '18:30',
      breakDurationMinutes: unpaid,
      breakStart,
      breakEnd,
      isNightShift: isNight,
      countFromActualCheckIn: Boolean(
        (today as { count_from_actual_check_in?: boolean })?.count_from_actual_check_in
        || dayTarget?.count_from_actual_check_in
      ),
    };
  }, [dayTarget, today]);

  const timeAtWorkHours = useMemo(() => {
    if (!cin) return 0;
    if (cout) {
      if (workedHours > 0) return workedHours;
      return provisionalNetWorkHours({
        checkIn: cin,
        checkOut: cout,
        ...netShiftOpts,
      });
    }
    return provisionalNetWorkHours({
      checkIn: cin,
      checkOut: formatNowHhMm(new Date(nowTick)),
      ...netShiftOpts,
    });
  }, [cin, cout, nowTick, workedHours, netShiftOpts]);

  const shiftDurationFormatted = useMemo(() => {
    if (!cin) return '00:00';
    if (cout) {
      if (today?.record?.work_duration_formatted) {
        return today.record.work_duration_formatted;
      }
      return formatHoursAndMinutes(timeAtWorkHours);
    }
    return formatOnShiftNet(timeAtWorkHours);
  }, [cin, cout, today?.record?.work_duration_formatted, timeAtWorkHours]);

  const elapsed = useMemo(() => {
    if (!cin || cout) return null;
    return shiftDurationFormatted;
  }, [cin, cout, shiftDurationFormatted]);

  const signedGapHours = signedLogGapHours(loggedHours, timeAtWorkHours);
  const absGapHours = Math.abs(signedGapHours);
  const isGapMatched = absGapHours <= LOG_GAP_MATCH_HOURS;
  const isOverLogged = signedGapHours > LOG_GAP_MATCH_HOURS;
  const isUnderLogged = signedGapHours < -LOG_GAP_MATCH_HOURS;
  const timeAtWorkFormatted = formatHoursAndMinutes(timeAtWorkHours);

  let trackerStatusLabel = 'Log Pending';
  let trackerStatusBg = theme.amberBg;
  let trackerStatusColor = theme.amber;

  if (cout) {
    if (isGapMatched && workedHours > 0 && loggedHours > 0) {
      trackerStatusLabel = 'Log Complete';
      trackerStatusBg = theme.emeraldBg;
      trackerStatusColor = theme.emerald;
    } else if (isOverLogged) {
      trackerStatusLabel = `${formatHoursAndMinutes(absGapHours)} over`;
      trackerStatusBg = theme.roseBg;
      trackerStatusColor = theme.rose;
    } else if (isUnderLogged) {
      trackerStatusLabel = `${formatHoursAndMinutes(absGapHours)} gap`;
      trackerStatusBg = theme.roseBg;
      trackerStatusColor = theme.rose;
    }
  } else if (cin) {
    if (isGapMatched && loggedHours > 0) {
      trackerStatusLabel = 'Caught Up';
      trackerStatusBg = theme.emeraldBg;
      trackerStatusColor = theme.emerald;
    } else if (isOverLogged) {
      trackerStatusLabel = `${formatHoursAndMinutes(absGapHours)} over`;
      trackerStatusBg = theme.roseBg;
      trackerStatusColor = theme.rose;
    } else if (isUnderLogged) {
      trackerStatusLabel = `${formatHoursAndMinutes(absGapHours)} gap`;
      trackerStatusBg = theme.amberBg;
      trackerStatusColor = theme.amber;
    } else {
      trackerStatusLabel = '0m Logged';
      trackerStatusBg = theme.amberBg;
      trackerStatusColor = theme.amber;
    }
  }

  const confirmBiometric = async () => {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Confirm it is you to punch',
      fallbackLabel: 'Use PIN',
      disableDeviceFallback: false,
    });
    if (!result.success) {
      throw new Error('Face ID / fingerprint / PIN was cancelled.');
    }
  };

  const punch = async (kind: 'in' | 'out', varianceReason?: string) => {
    if (today?.is_off_day) throw new Error(`Check-in is closed. ${today.off_day_label || 'Official rest day'}.`);
    if (!deviceUuid) throw new Error('Device is not registered yet.');
    if (!online) throw new Error('You are offline. Connect to the internet, then punch. Time is recorded on the server.');
    const data = today;
    const officeNetwork = Boolean(data?.is_ip_verified);
    const gpsPromise = captureGps(data, { allowCached: true, required: !isWfh && !officeNetwork });
    await confirmBiometric();
    const gps = await gpsPromise;
    if (!gps && !isWfh && !officeNetwork) throw new Error('Could not read GPS. Step near a window and try again.');
    const loc = gpsFieldsForPunch(gps, officeNetwork && !isWfh);
    const body: Record<string, unknown> = {
      device_uuid: deviceUuid,
      biometric_verified: true,
      is_mocked: Boolean(gps?.mocked),
      ...loc,
    };
    if (kind === 'in') {
      body.notes = isWfh ? 'WFH Approved Check-In' : 'Office Check-In';
      await api('/attendance/check-in', { method: 'POST', body: JSON.stringify(body) });
    } else {
      body.notes = 'Shift check-out';
      if (varianceReason) body.variance_reason = varianceReason;
      await api('/attendance/check-out', { method: 'POST', body: JSON.stringify(body) });
    }
    await load();
  };

  const onPress = async (kind: 'in' | 'out') => {
    if (punchingRef.current || busy) return;
    punchingRef.current = true;
    setError('');
    setBusy(true);
    try {
      if (kind === 'out') {
        const liveGate = computeCheckoutGateType({
          checkIn: cin,
          checkOut: formatNowHhMm(new Date()),
          shiftStart: today?.shift?.start_time,
          shiftEnd: today?.shift?.end_time,
          isNightShift: Boolean(today?.shift?.is_night_shift),
          breakDurationMinutes: scheduledBreakMinutes(today),
          expectedHours: today?.shift?.expected_hours,
          overtimeBufferMinutes: today?.shift?.overtime_buffer_minutes ?? 5,
          undertimeBufferMinutes: today?.shift?.undertime_buffer_minutes ?? 5,
          isShortLeave: Boolean(today?.record?.is_short_leave),
          countFromActualCheckIn: Boolean((today as { count_from_actual_check_in?: boolean })?.count_from_actual_check_in),
          skipUndertimeAfter: (today as { relaxed_leave_from?: string | null })?.relaxed_leave_from,
        });

        if (liveGate === 'overtime' || liveGate === 'undertime') {
          setReasonGateType(liveGate);
          setGateMessage(null);
          setBusy(false);
          punchingRef.current = false;
          setReasonOpen(true);
          return;
        }

        // If local calculation is 'none', also check server gate in case server has special policy
        let currentToday = today;
        const cachedGate = currentToday?.checkout_gate;
        if (cachedGate?.type && cachedGate.type !== 'none') {
          try {
            currentToday = await withTimeout(load(), 1500, 'today-timeout');
          } catch {
            currentToday = today;
          }
        }
        const gate = currentToday?.checkout_gate;
        if (gate?.type && gate.type !== 'none') {
          setReasonGateType(gate.type as CheckoutGateType);
          setGateMessage(gate.message || null);
          setBusy(false);
          punchingRef.current = false;
          setReasonOpen(true);
          return;
        }
      }
      await punch(kind);
      setPunchSuccess(true);
      setTimeout(() => setPunchSuccess(false), 800);
    } catch (err: any) {
      const errMsg = err?.message || String(err || '');
      const lower = errMsg.toLowerCase();
      const isReasonRequired =
        lower.includes('reason') ||
        lower.includes('overtime') ||
        lower.includes('undertime') ||
        lower.includes('leaving early') ||
        lower.includes('variance');

      if (isReasonRequired) {
        const isOt = lower.includes('overtime');
        setReasonGateType(isOt ? 'overtime' : 'undertime');
        setGateMessage(errMsg);
        setError('');
        setReasonOpen(true);
        return;
      }
      setError(errMsg || 'Punch failed');
    } finally {
      punchingRef.current = false;
      setBusy(false);
    }
  };

  const submitReason = async () => {
    if (punchingRef.current || busy) return;
    if (reason.trim().length < 3) {
      Alert.alert('Reason required', 'Please explain overtime or leaving early.');
      return;
    }
    punchingRef.current = true;
    setBusy(true);
    try {
      await punch('out', reason.trim());
      setPunchSuccess(true);
      setTimeout(() => setPunchSuccess(false), 800);
      setReasonOpen(false);
      setReason('');
      setReasonGateType(null);
      setGateMessage(null);
    } catch (err: any) {
      setError(err.message || 'Check-out failed');
    } finally {
      punchingRef.current = false;
      setBusy(false);
    }
  };

  let btnLabel = 'Tap to Check In';
  let btnColor = theme.cardHover;
  let btnDisabled = true;
  let btnIcon: keyof typeof Ionicons.glyphMap = 'finger-print';
  if (canIn) {
    btnLabel = 'Tap to Check In';
    btnColor = theme.primarySolid;
    btnDisabled = false;
    btnIcon = 'finger-print';
  } else if (canOut) {
    btnLabel = 'Check Out';
    btnColor = theme.roseSolid;
    btnDisabled = false;
    btnIcon = 'exit-outline';
  } else if (cout) {
    btnLabel = 'Shift complete';
    btnColor = theme.cardHover;
    btnDisabled = true;
    btnIcon = 'checkmark-circle';
  } else if (today?.shift_ended) {
    btnLabel = 'Shift Ended';
    btnColor = theme.cardHover;
    btnDisabled = true;
    btnIcon = 'lock-closed';
  }

  const [taskCounts, setTaskCounts] = useState<HomeTaskCounts | null>(
    () => getModuleCache('home-tasks'),
  );

  useEffect(() => {
    if (!canAccessTasks(user)) return;
    const cached = getModuleCache<HomeTaskCounts>('home-tasks');
    if (cached) setTaskCounts(cached);
    // Tiles only need counts: one small request, the server counts every stage.
    void listTasks({ scope: 'mine', limit: 1 })
      .then((res) => {
        const next = homeCountsFromStageCounts(res.stage_counts);
        setModuleCache('home-tasks', next);
        setTaskCounts(next);
      })
      .catch(() => {});
  }, [user]);

  const identityBits = [user?.department, prettyRole(user?.role)].filter(Boolean);
  const identityLine = identityBits.join(' ');
  const shiftWindow =
    today?.shift?.start_time || today?.shift?.end_time
      ? `${formatTime(today?.shift?.start_time)} – ${formatTime(today?.shift?.end_time)}`
      : null;
  const shiftName = today?.shift?.name || 'Shift';
  const contextLine = [identityLine || null, shiftWindow ? `${shiftName} (${shiftWindow})` : shiftName]
    .filter(Boolean)
    .join(' · ');

  if (initialLoading && !today) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]}>
        <ScreenGreeting name={user?.name} />
        <HomeScreenSkeleton />
      </SafeAreaView>
    );
  }

  const expectedShiftHours = Number(today?.shift?.expected_hours) || 8;
  const focusProgress = cin && !cout && timeAtWorkHours > 0
    ? Math.min(100, Math.round((timeAtWorkHours / Math.max(timeAtWorkHours + 0.01, expectedShiftHours)) * 100))
    : cin && cout
      ? 100
      : 0;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]}>
      <ScreenGreeting
        name={user?.name}
        subtitle={
          contextLine ? (
            <Text style={styles.contextLine} numberOfLines={2}>
              {contextLine}
            </Text>
          ) : null
        }
      />
      <ScrollView contentContainerStyle={styles.scroll}>
        {!isAttendanceTracked(user) ? (
          <View style={styles.restCard}>
            <Ionicons name="shield-checkmark-outline" size={36} color={theme.primary} />
            <Text style={styles.restTitle}>Attendance Tracking Off</Text>
            <Text style={styles.restBody}>
              Attendance tracking is disabled for your account. You do not need to punch in or out.
            </Text>
          </View>
        ) : isOffDay ? (
          <View style={styles.restCard}>
            <Ionicons name="calendar-outline" size={36} color={theme.primary} />
            <Text style={styles.restTitle}>{offDayLabel}</Text>
            <Text style={styles.restBody}>
              Check-in and check-out are closed today (Sunday, first Saturday, or a company holiday).
              Leave, WFH, and punch corrections can still be submitted from Requests.
            </Text>
          </View>
        ) : (
          <FadeIn>
            <View style={styles.focusCard}>
              <SuccessBurst show={punchSuccess} backgroundColor={theme.isDark ? 'rgba(29,32,71,0.95)' : 'rgba(255,255,255,0.95)'} />
              <Text style={styles.focusKicker}>Today&apos;s focus</Text>
              <Text style={styles.focusTitle}>{shiftName}</Text>
              <Text style={styles.focusMeta}>
                {shiftWindow || 'Shift window not set'}
                {elapsed ? ` · ${elapsed} on shift` : ''}
              </Text>
              <View style={styles.focusProgressTrack}>
                <View style={[styles.focusProgressFill, { width: `${focusProgress}%` }]} />
              </View>
              <View style={[styles.pills, { marginBottom: 10 }]}>
                <VerifyPill ok={Boolean(gpsOk)} icon="location-outline" label={isWfh ? 'WFH' : 'Geofence'} />
                <VerifyPill ok={Boolean(wifiOk)} icon="wifi-outline" label={isWfh ? 'Remote' : 'Office Wi-Fi'} />
              </View>
              {cout ? (
                <View style={styles.completedInline}>
                  <Ionicons name="checkmark-circle" size={18} color="#A7F3D0" />
                  <Text style={styles.completedInlineText}>
                    Checked out at {formatTime(cout)} · {shiftDurationFormatted}
                  </Text>
                </View>
              ) : (
                <Pressable
                  disabled={busy || btnDisabled}
                  onPress={() => {
                    if (busy || btnDisabled) return;
                    void onPress(canIn ? 'in' : 'out');
                  }}
                  style={({ pressed }) => [
                    styles.focusCta,
                    { backgroundColor: btnColor, opacity: busy || btnDisabled ? 0.55 : pressed ? 0.9 : 1 },
                  ]}
                >
                  {busy ? (
                    <ActivityIndicator color={theme.onPrimary} />
                  ) : (
                    <>
                      <Ionicons name={btnIcon} size={18} color={theme.onPrimary} />
                      <Text style={styles.focusCtaText}>{btnLabel}</Text>
                    </>
                  )}
                </Pressable>
              )}
            </View>
          </FadeIn>
        )}
        {!!error && <Text style={styles.error}>{error}</Text>}

        {isAttendanceTracked(user) && !isOffDay ? (
          <View style={styles.homeOverview}>
            <View style={styles.homeOverviewHead}>
              <Text style={styles.homeSectionTitle}>Overview</Text>
            </View>
            <View style={styles.metricsRow}>
              <View style={[styles.homeTile, { backgroundColor: theme.indigoBg, borderColor: theme.indigoBorder }]}>
                <Text style={styles.homeTileLabel}>Time at work</Text>
                <Text style={styles.homeTileValue}>{cin ? timeAtWorkFormatted : '—'}</Text>
              </View>
              <View style={[styles.homeTile, { backgroundColor: theme.emeraldBg, borderColor: theme.emeraldBorder }]}>
                <Text style={styles.homeTileLabel}>Logged</Text>
                <Text style={styles.homeTileValue}>
                  {loggedHours > 0 ? formatHoursAndMinutes(loggedHours) : '0m'}
                </Text>
              </View>
            </View>
            <View style={styles.metricsRow}>
              <View style={[styles.homeTile, { backgroundColor: theme.amberBg, borderColor: theme.amberBorder }]}>
                <Text style={styles.homeTileLabel}>To do</Text>
                <Text style={styles.homeTileValue}>{taskCounts ? String(taskCounts.todo) : '—'}</Text>
              </View>
              <View style={[styles.homeTile, { backgroundColor: theme.infoBg, borderColor: theme.infoBorder }]}>
                <Text style={styles.homeTileLabel}>In progress</Text>
                <Text style={styles.homeTileValue}>{taskCounts ? String(taskCounts.progress) : '—'}</Text>
              </View>
            </View>
            <View style={styles.metricsRow}>
              <View style={[styles.homeTile, { backgroundColor: theme.violetBg, borderColor: theme.violetBorder }]}>
                <Text style={styles.homeTileLabel}>In review</Text>
                <Text style={styles.homeTileValue}>{taskCounts ? String(taskCounts.review ?? 0) : '—'}</Text>
              </View>
              <View style={[styles.homeTile, { backgroundColor: theme.emeraldBg, borderColor: theme.emeraldBorder }]}>
                <Text style={styles.homeTileLabel}>Completed</Text>
                <Text style={styles.homeTileValue}>{taskCounts ? String(taskCounts.done) : '—'}</Text>
              </View>
            </View>
          </View>
        ) : null}

        <View style={styles.scheduleCard}>
          <View style={styles.cardHead}>
            <Text style={styles.homeSectionTitle}>Today&apos;s schedule</Text>
            {isOffDay ? (
              <View style={[styles.statusBadge, { backgroundColor: theme.indigoBg }]}>
                <Text style={[styles.statusText, { color: theme.primary }]}>Rest day</Text>
              </View>
            ) : !cin ? (
              <View style={[styles.statusBadge, { backgroundColor: theme.neutralBg }]}>
                <Text style={[styles.statusText, { color: theme.textMuted }]}>Not checked in</Text>
              </View>
            ) : isLate ? (
              <View style={[styles.statusBadge, { backgroundColor: theme.roseBg }]}>
                <Text style={[styles.statusText, { color: theme.rose }]}>Late (+{lateMinutes}m)</Text>
              </View>
            ) : (
              <View style={[styles.statusBadge, { backgroundColor: theme.emeraldBg }]}>
                <Text style={[styles.statusText, { color: theme.emerald }]}>On time</Text>
              </View>
            )}
          </View>
          {[
            { label: 'Check in', value: formatTime(cin), done: Boolean(cin) },
            { label: breakMins > 0 ? `Break (${breakMins}m)` : 'Break', value: breakMins > 0 ? `${breakMins}m` : '—', done: Boolean(cin) && breakMins > 0 },
            { label: 'Check out', value: formatTime(cout), done: Boolean(cout) },
          ].map((row) => (
            <View key={row.label} style={styles.scheduleRow}>
              <View style={[styles.scheduleDot, { backgroundColor: row.done ? theme.primary : theme.borderStrong }]} />
              <Text style={styles.scheduleLabel}>{row.label}</Text>
              <Text style={styles.scheduleValue}>{row.value || '—'}</Text>
            </View>
          ))}
        </View>
        <ModuleShortcutGrid shortcuts={layout.shortcuts} />
      </ScrollView>

      <Modal
        visible={reasonOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setReasonOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior="padding"
          style={styles.centerModalWrapper}
        >
          <Pressable style={styles.backdropPressable} onPress={Keyboard.dismiss} />
          <View style={styles.centerCard}>
            {(() => {
              const effectiveGate =
                reasonGateType ||
                (today?.checkout_gate?.type as CheckoutGateType) ||
                'overtime';
              const otBufferMins = today?.shift?.overtime_buffer_minutes ?? 5;
              const isOvertime = effectiveGate === 'overtime';
              const subtitle =
                gateMessage ||
                today?.checkout_gate?.message ||
                (isOvertime
                  ? `Overtime exceeds the ${otBufferMins}m buffer past your shift target.`
                  : `You are leaving before ${today?.checkout_gate?.shift_end || today?.shift?.end_time || 'shift end'}. Enter the reason, then the shift will close.`);
              return (
                <>
                  <View style={styles.modalHeaderRow}>
                    <Text style={styles.reasonTitle} numberOfLines={1}>
                      {isOvertime ? 'Overtime reason' : 'Leaving early reason'}
                    </Text>
                    <Pressable
                      onPress={() => {
                        Keyboard.dismiss();
                        setReasonOpen(false);
                      }}
                      hitSlop={12}
                      style={styles.modalCloseBtn}
                    >
                      <Ionicons name="close" size={18} color={theme.slate} />
                    </Pressable>
                  </View>
                  <Text style={styles.modalSubtitle}>{subtitle}</Text>

                  {isOvertime ? (
                    <View style={styles.reasonHint}>
                      <Text style={styles.reasonHintTitle}>What did you work on?</Text>
                      <Text style={styles.reasonHintBody}>
                        List the tasks finished in this overtime. Time inside the {otBufferMins}-minute
                        grace buffer does not need a reason.
                      </Text>
                    </View>
                  ) : null}

                  <TextInput
                    style={styles.centerInput}
                    placeholder={
                      isOvertime
                        ? 'e.g. Finished PR #104, tested edge cases, joined a client call'
                        : 'Why are you checking out at this time?'
                    }
                    placeholderTextColor={theme.textMuted}
                    keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                    value={reason}
                    onChangeText={setReason}
                    multiline
                    textAlignVertical="top"
                    blurOnSubmit
                    returnKeyType="done"
                  />
                </>
              );
            })()}

            <Pressable
              style={[styles.modalSubmitBtn, { opacity: busy ? 0.6 : 1 }]}
              onPress={submitReason}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color={theme.onPrimary} />
              ) : (
                <Text style={styles.modalSubmitBtnText}>Submit check-out</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setReasonOpen(false);
              }}
              style={styles.reasonCancelBtn}
            >
              <Text style={styles.reasonCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

function VerifyPill({ ok, icon, label }: { ok: boolean; icon: keyof typeof Ionicons.glyphMap; label: string }) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const bg = theme.isDark
    ? ok
      ? 'rgba(16, 185, 129, 0.18)'
      : 'rgba(245, 158, 11, 0.18)'
    : ok
      ? '#ECFDF5'
      : '#FFFBEB';
  const borderColor = theme.isDark
    ? ok
      ? 'rgba(52, 211, 153, 0.34)'
      : 'rgba(251, 191, 36, 0.34)'
    : 'transparent';
  const fg = ok ? theme.emerald : theme.amber;
  return (
    <View style={[styles.pill, { backgroundColor: bg, borderColor, borderWidth: theme.isDark ? 1 : 0 }]}>
      <Ionicons name={icon} size={14} color={fg} />
      <Text style={{ color: fg, fontWeight: '700', fontSize: 12 }}>{label}</Text>
    </View>
  );
}

function TimelineStep({ label, value, done }: { label: string; value: string; done: boolean }) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.step}>
      <View style={[styles.dot, { backgroundColor: done ? theme.primary : theme.border }]} />
      <Text style={styles.stepLabel}>{label}</Text>
      <Text style={styles.stepValue}>{value}</Text>
    </View>
  );
}

type DailyMatrixRow = {
  user_id: string;
  employee_name: string;
  avatar_url?: string | null;
  department?: string;
  role?: string;
  shift_name?: string;
  shift_timing?: string;
  check_in?: string | null;
  check_out?: string | null;
  punch_in?: string | null;
  punch_out?: string | null;
  status?: string;
  status_badge?: string;
  work_hours?: string;
  is_late?: boolean;
  is_wfh_approved?: boolean;
  notes?: string | null;
};

type DailyMatrixSummary = {
  total_headcount?: number;
  present?: number;
  on_time?: number;
  late?: number;
  wfh?: number;
  leaves?: number;
  absent?: number;
};

type DailyMatrixResponse = {
  date: string;
  summary?: DailyMatrixSummary;
  total_employees?: number;
  present_count?: number;
  absent_count?: number;
  late_count?: number;
  wfh_count?: number;
  leave_count?: number;
  rows?: DailyMatrixRow[];
};

function parseDate(iso: string) {
  if (!iso) return new Date();
  const parts = iso.split('-').map(Number);
  if (parts.length === 3 && parts.every((n) => !isNaN(n))) {
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  }
  return new Date();
}

function toIsoDate(d: Date = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function todayIso() {
  return toIsoDate(new Date());
}

function AdminOverviewScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const layout = useMemo(() => resolveTabs(user), [user]);
  const initialDate = todayIso();
  const initialCached = getCachedMatrix(initialDate);
  const [matrix, setMatrix] = useState<DailyMatrixResponse | null>(
    () => (initialCached?.data.matrix as DailyMatrixResponse | null) ?? null,
  );
  const [pendingCount, setPendingCount] = useState<number>(
    () => initialCached?.data.pendingCount ?? 0,
  );
  const [loading, setLoading] = useState(() => !initialCached);
  const [isFetchingDate, setIsFetchingDate] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<string>('all');
  const [lastUpdated, setLastUpdated] = useState('');
  const [selectedDate, setSelectedDate] = useState<string>(initialDate);
  const [showDatePicker, setShowDatePicker] = useState<boolean>(false);
  const [draftDate, setDraftDate] = useState<Date>(new Date());

  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeDateRef = useRef<string>(selectedDate);
  const reqIdRef = useRef(0);
  const didBlurRef = useRef(false);
  const hasSettledOnce = useRef(false);
  const matrixRef = useRef(matrix);
  activeDateRef.current = selectedDate;
  matrixRef.current = matrix;

  const isToday = selectedDate === todayIso();

  const executeFetch = useCallback(
    async (
      dateStr: string,
      opts: { force?: boolean; soft?: boolean; background?: boolean } = {},
    ) => {
      const { force = false, soft = false, background = false } = opts;
      activeDateRef.current = dateStr;
      const cached = getCachedMatrix(dateStr);
      const stale = isAttendanceCacheStale(cached, dateStr);

      if (cached && !force) {
        setMatrix(cached.data.matrix as DailyMatrixResponse);
        setPendingCount(cached.data.pendingCount);
        setLoading(false);
        setIsFetchingDate(false);
        // Soft/settled navigation: skip network when fresh.
        // Background poll: always refresh silently for live attendance.
        if (!background && !stale) return;
      }

      // Blocking loader only on cache miss for user-driven loads (not poll/focus).
      if (!cached && !soft && !background) {
        const current = matrixRef.current;
        if (!current || current.date !== dateStr) setIsFetchingDate(true);
      }

      const reqId = ++reqIdRef.current;

      try {
        const isDateToday = dateStr === todayIso();
        const query = isDateToday ? '' : `?date=${dateStr}`;
        const [matrixRes, pendingRes] = await Promise.all([
          api<DailyMatrixResponse>(`/attendance/matrix${query}`),
          api<any[]>('/leaves/pending').catch(() => []),
        ]);

        if (reqId !== reqIdRef.current || activeDateRef.current !== dateStr) return;

        if (matrixRes) {
          const pending = Array.isArray(pendingRes) ? pendingRes.length : 0;
          setCachedMatrix(dateStr, matrixRes, pending);
          setMatrix(matrixRes);
          setPendingCount(pending);
          const d = new Date();
          setLastUpdated(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        }
      } catch (err: any) {
        console.error('Failed to load matrix in admin overview:', err);
      } finally {
        if (reqId === reqIdRef.current && activeDateRef.current === dateStr) {
          setLoading(false);
          setIsFetchingDate(false);
          setRefreshing(false);
        }
      }
    },
    [],
  );

  // Cache-first paint + settle debounce when selectedDate changes.
  useEffect(() => {
    const cached = getCachedMatrix(selectedDate);
    if (cached) {
      setMatrix(cached.data.matrix as DailyMatrixResponse);
      setPendingCount(cached.data.pendingCount);
      setIsFetchingDate(false);
      setLoading(false);
    } else {
      setIsFetchingDate(true);
    }

    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    const delay = hasSettledOnce.current ? OVERVIEW_SETTLE_MS : 0;
    hasSettledOnce.current = true;
    debounceTimer.current = setTimeout(() => {
      void executeFetch(selectedDate, { force: false });
    }, delay);

    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [selectedDate, executeFetch]);

  useEffect(() => {
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, []);

  // Safety watchdog: ensure loading indicator never stays stuck if network hangs
  useEffect(() => {
    if (!isFetchingDate) return;
    const watchdog = setTimeout(() => {
      setIsFetchingDate(false);
    }, 6000);
    return () => clearTimeout(watchdog);
  }, [isFetchingDate]);

  // Silent live refresh while viewing today — never flips the loading UI.
  useEffect(() => {
    if (selectedDate !== todayIso()) return;
    const interval = setInterval(() => {
      void executeFetch(todayIso(), { background: true });
    }, OVERVIEW_POLL_MS);
    return () => clearInterval(interval);
  }, [selectedDate, executeFetch]);

  // Soft revalidate on tab return — keep previous matrix on screen.
  useFocusEffect(
    useCallback(() => {
      if (!didBlurRef.current) {
        return () => {
          didBlurRef.current = true;
        };
      }
      void executeFetch(activeDateRef.current, { soft: true });
      return () => {
        didBlurRef.current = true;
      };
    }, [executeFetch]),
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void executeFetch(selectedDate, { force: true });
  }, [executeFetch, selectedDate]);

  const handleShiftDay = (delta: number) => {
    const cur = parseDate(selectedDate);
    cur.setDate(cur.getDate() + delta);
    const nextIso = toIsoDate(cur);
    if (delta > 0 && nextIso > todayIso()) return;
    setSelectedDate(nextIso);
  };

  const handleSelectDate = (newDate: string) => {
    if (newDate > todayIso()) return;
    setSelectedDate(newDate);
  };

  const rows = matrix?.rows || [];

  const selectedDateObj = parseDate(selectedDate);
  const isSelectedSunday = selectedDateObj.getDay() === 0;
  const isSelectedFirstSat = selectedDateObj.getDay() === 6 && selectedDateObj.getDate() <= 7;

  // Detect if day is marked as company holiday from rows or notes
  const isHolidayDate = rows.length > 0 && rows.every((r) => {
    const cin = r.check_in || r.punch_in;
    return !cin && (
      r.status === 'holiday' ||
      r.status_badge === 'Holiday' ||
      String(r.notes || '').toLowerCase().includes('holiday')
    );
  });

  const isWholeDayOff = isSelectedSunday || isSelectedFirstSat || isHolidayDate;
  const offDayTitle = isHolidayDate
    ? (rows.find((r) => r.notes)?.notes || 'Company Holiday')
    : isSelectedSunday
    ? 'Sunday Off'
    : isSelectedFirstSat
    ? '1st Saturday Off'
    : 'Rest Day';

  // Derive counts directly matching desktop daily matrix
  const totalEmployees = matrix?.total_employees ?? matrix?.summary?.total_headcount ?? (rows.length || 0);
  const presentCount = matrix?.present_count ?? matrix?.summary?.present ?? 0;
  const onTimeCount = matrix?.summary?.on_time ?? Math.max(0, presentCount - (matrix?.late_count || matrix?.summary?.late || 0));
  const lateCount = matrix?.late_count ?? matrix?.summary?.late ?? 0;
  const wfhCount = matrix?.wfh_count ?? matrix?.summary?.wfh ?? 0;
  const leaveCount = matrix?.leave_count ?? matrix?.summary?.leaves ?? 0;

  // Real absences: strictly 0 on Sundays/holidays/off-days
  const actualAbsentCount = isWholeDayOff
    ? 0
    : (matrix?.absent_count !== undefined
        ? matrix.absent_count
        : Math.max(0, totalEmployees - presentCount - wfhCount - leaveCount));

  const attendancePercent =
    totalEmployees > 0 && !isWholeDayOff ? Math.round((presentCount / totalEmployees) * 100) : 0;

  const filteredEmployees = useMemo(() => {
    return rows.filter((e) => {
      const name = e.employee_name || '';
      const dept = e.department || '';
      const matchesSearch =
        !search ||
        name.toLowerCase().includes(search.toLowerCase()) ||
        dept.toLowerCase().includes(search.toLowerCase());
      if (!matchesSearch) return false;

      const cin = e.check_in || e.punch_in;
      const isPres = Boolean(cin);
      const isLate = Boolean(e.status === 'late' || (e.status !== 'wfh' && e.is_late));
      const isWfh = Boolean(e.status === 'wfh' || e.is_wfh_approved || e.status_badge === 'WFH');
      const isLeave =
        ['sick_leave', 'casual_leave', 'annual_leave', 'unpaid_leave', 'short_leave', 'on_leave'].includes(
          String(e.status || ''),
        ) ||
        e.status_badge === 'Leave' ||
        e.status_badge === 'Annual Leave' ||
        e.status_badge === 'Sick Leave';

      const isSundayOff = !isPres && !isWfh && !isLeave && (e.status === 'sunday_off' || e.status_badge === 'Sunday Off' || isSelectedSunday);
      const isFirstSatOff = !isPres && !isWfh && !isLeave && (e.status === 'first_saturday_off' || e.status_badge === '1st Sat Off' || isSelectedFirstSat);
      const isHoliday = !isPres && !isWfh && !isLeave && (e.status === 'holiday' || e.status_badge === 'Holiday' || String(e.notes || '').toLowerCase().includes('holiday') || isHolidayDate);
      const isOff = isSundayOff || isFirstSatOff || isHoliday;
      const isActualAbsent = !isPres && !isWfh && !isLeave && !isOff;

      if (filter === 'all') return true;
      if (filter === 'present') return isPres;
      if (filter === 'late') return isLate;
      if (filter === 'wfh') return isWfh;
      if (filter === 'leave') return isLeave;
      if (filter === 'off_day') return isOff;
      if (filter === 'absent') return isActualAbsent;
      return true;
    });
  }, [rows, search, filter, isSelectedSunday, isSelectedFirstSat, isHolidayDate]);

  if (loading && !matrix) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]} edges={['top']}>
        <ScreenGreeting name={user?.name} fullName fallback="Admin" />
        <ScrollView contentContainerStyle={styles.adminScroll} scrollEnabled={false}>
          <OverviewAttendanceSkeleton employeeRows={5} />
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]} edges={['top']}>
      <ScreenGreeting
        name={user?.name}
        fullName
        fallback="Admin"
        trailing={
          canAccessDailyLog(user) ? (
            <Pressable
              style={styles.logsHeaderBtn}
              onPress={() =>
                router.navigate({
                  pathname: '/(tabs)/daily-log',
                  params: { date: selectedDate },
                } as any)
              }
              hitSlop={6}
            >
              <Ionicons name="document-text-outline" size={16} color={theme.primary} />
              <Text style={styles.logsHeaderBtnText}>Logs</Text>
            </Pressable>
          ) : null
        }
        subtitle={
          <View style={styles.livePulseRow}>
            {isToday ? (
              <>
                <View style={styles.liveDot} />
                <Text style={styles.liveText}>
                  Live Attendance {lastUpdated ? `· ${lastUpdated}` : ''}
                </Text>
              </>
            ) : isWholeDayOff ? (
              <>
                <Ionicons name="calendar" size={13} color={theme.primary} />
                <Text style={[styles.liveText, { color: theme.primary, fontWeight: '600' }]}>
                  {offDayTitle} · {formatDisplayDate(selectedDate)}
                </Text>
              </>
            ) : (
              <>
                <Ionicons name="time-outline" size={13} color={theme.primary} />
                <Text style={[styles.liveText, { color: theme.primary, fontWeight: '600' }]}>
                  Historical Archive · {formatDisplayDate(selectedDate)}
                </Text>
              </>
            )}
          </View>
        }
      />
      <ScrollView
        contentContainerStyle={styles.adminScroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.primary}
            colors={[theme.primarySolid]}
          />
        }
      >
        {/* Date Selector Navigation Bar */}
        <View style={styles.dateSelectorCard}>
          <Pressable
            style={styles.dateNavArrow}
            onPress={() => handleShiftDay(-1)}
            hitSlop={8}
          >
            <Ionicons name="chevron-back" size={18} color={theme.text} />
          </Pressable>

          <Pressable
            style={styles.dateCenterBtn}
            onPress={() => {
              setDraftDate(parseDate(selectedDate));
              setShowDatePicker(true);
            }}
          >
            <Ionicons name="calendar-outline" size={16} color={theme.primary} />
            <Text style={styles.dateCenterText}>
              {isToday ? `Today, ${formatDisplayDate(selectedDate)}` : formatDisplayDate(selectedDate)}
            </Text>
            {isFetchingDate ? (
              <ActivityIndicator size="small" color={theme.primary} style={{ marginLeft: 2 }} />
            ) : (
              <Ionicons name="chevron-down" size={14} color={theme.textMuted} />
            )}
          </Pressable>

          <Pressable
            style={[styles.dateNavArrow, isToday && { opacity: 0.3 }]}
            disabled={isToday}
            onPress={() => handleShiftDay(1)}
            hitSlop={8}
          >
            <Ionicons name="chevron-forward" size={18} color={theme.text} />
          </Pressable>

          {!isToday && (
            <Pressable
              style={styles.todayJumpBadge}
              onPress={() => handleSelectDate(todayIso())}
            >
              <Text style={styles.todayJumpText}>Today</Text>
            </Pressable>
          )}
        </View>

        {/* Android Native Date Picker */}
        {showDatePicker && Platform.OS === 'android' && (
          <DateTimePicker
            value={parseDate(selectedDate)}
            mode="date"
            display="default"
            themeVariant={theme.isDark ? 'dark' : 'light'}
            maximumDate={new Date()}
            onChange={(_, date) => {
              setShowDatePicker(false);
              if (date) {
                handleSelectDate(toIsoDate(date));
              }
            }}
          />
        )}

        {/* iOS Native Modal Date Picker */}
        {Platform.OS === 'ios' && (
          <Modal visible={showDatePicker} transparent animationType="slide">
            <Pressable style={styles.modalOverlay} onPress={() => setShowDatePicker(false)} />
            <View style={styles.modalContent}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Select Attendance Date</Text>
                <Pressable
                  style={styles.modalDoneBtn}
                  onPress={() => {
                    handleSelectDate(toIsoDate(draftDate));
                    setShowDatePicker(false);
                  }}
                >
                  <Text style={styles.modalDoneText}>Done</Text>
                </Pressable>
              </View>
              <View style={styles.datePickerBox}>
                <DateTimePicker
                  value={draftDate}
                  mode="date"
                  display="inline"
                  themeVariant={theme.isDark ? 'dark' : 'light'}
                  textColor={theme.text}
                  accentColor={theme.primary}
                  maximumDate={new Date()}
                  style={styles.inlineDatePicker}
                  onChange={(_, date) => {
                    if (date) setDraftDate(date);
                  }}
                />
              </View>
            </View>
          </Modal>
        )}

        {/* Pending Approvals Callout Banner */}
        {pendingCount > 0 && (
          <Pressable
            style={styles.pendingActionBanner}
            onPress={() => router.push('/(tabs)/requests')}
          >
            <View style={styles.pendingActionLeft}>
              <View style={styles.pendingBadgeIcon}>
                <Ionicons name="shield-checkmark" size={18} color={theme.onPrimary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.pendingActionTitle}>
                  {pendingCount} Requests Pending Approval
                </Text>
                <Text style={styles.pendingActionSub}>
                  Leaves, corrections & overtime awaiting review
                </Text>
              </View>
            </View>
            <Ionicons name="chevron-forward" size={18} color={theme.primary} />
          </Pressable>
        )}

        {/* Date miss only — poll/focus never set isFetchingDate */}
        {isFetchingDate ? (
          <OverviewAttendanceSkeleton employeeRows={5} />
        ) : (
          <>
            <View style={styles.metricsContainer}>
              <View style={styles.metricsRow}>
                <View style={[styles.metricCard, { backgroundColor: theme.emeraldBg, borderColor: theme.emeraldBorder }]}>
                  <Text style={styles.metricLabel}>Present</Text>
                  <Text style={styles.metricValue}>
                    {presentCount}
                    <Text style={styles.metricTotal}> / {totalEmployees}</Text>
                  </Text>
                  <View style={styles.progressBarBg}>
                    <View style={[styles.progressBarFill, { width: isWholeDayOff ? '0%' : `${Math.min(100, attendancePercent)}%` }]} />
                  </View>
                  <Text style={styles.metricFooter}>
                    {isWholeDayOff ? 'Company Rest Day' : `${attendancePercent}% attendance`}
                  </Text>
                </View>

                <View style={[styles.metricCard, { backgroundColor: theme.indigoBg, borderColor: theme.indigoBorder }]}>
                  <Text style={styles.metricLabel}>Punctuality</Text>
                  <View style={styles.dualStatRow}>
                    <View style={styles.dualStatCol}>
                      <Text style={[styles.dualStatNum, { color: theme.emerald }]}>{onTimeCount}</Text>
                      <Text style={styles.dualStatLabel}>On Time</Text>
                    </View>
                    <View style={styles.metricSep} />
                    <View style={styles.dualStatCol}>
                      <Text style={[styles.dualStatNum, { color: lateCount > 0 ? theme.rose : theme.textMuted }]}>
                        {lateCount}
                      </Text>
                      <Text style={styles.dualStatLabel}>Late</Text>
                    </View>
                  </View>
                </View>
              </View>

              <View style={styles.metricsRow}>
                <View style={[styles.metricCard, { backgroundColor: theme.violetBg, borderColor: theme.violetBorder }]}>
                  <Text style={styles.metricLabel}>Remote & Leaves</Text>
                  <View style={styles.dualStatRow}>
                    <View style={styles.dualStatCol}>
                      <Text style={[styles.dualStatNum, { color: theme.info }]}>{wfhCount}</Text>
                      <Text style={styles.dualStatLabel}>WFH</Text>
                    </View>
                    <View style={styles.metricSep} />
                    <View style={styles.dualStatCol}>
                      <Text style={[styles.dualStatNum, { color: theme.violet }]}>{leaveCount}</Text>
                      <Text style={styles.dualStatLabel}>Leave</Text>
                    </View>
                  </View>
                </View>

                <View
                  style={[
                    styles.metricCard,
                    {
                      backgroundColor: isWholeDayOff ? theme.neutralBg : theme.roseBg,
                      borderColor: isWholeDayOff ? theme.neutralBorder : theme.roseBorder,
                    },
                  ]}
                >
                  <Text style={styles.metricLabel}>{isWholeDayOff ? 'Company Status' : 'Unreported'}</Text>
                  {isWholeDayOff ? (
                    <>
                      <Text style={[styles.metricValue, { color: theme.primary, fontSize: 18 }]}>
                        {offDayTitle}
                      </Text>
                      <Text style={styles.metricFooter}>Official non-working day</Text>
                    </>
                  ) : (
                    <>
                      <Text style={[styles.metricValue, { color: actualAbsentCount > 0 ? theme.rose : theme.text }]}>
                        {actualAbsentCount}
                      </Text>
                      <Text style={styles.metricFooter}>Missing clock-in</Text>
                    </>
                  )}
                </View>
              </View>
            </View>

        {/* Live Employee Directory Section */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.adminSectionTitle}>Live Team Directory</Text>
          <Text style={styles.adminSectionCount}>
            {filteredEmployees.length} of {totalEmployees}
          </Text>
        </View>

        {/* Search Input */}
        <View style={styles.searchBar}>
          <Ionicons name="search-outline" size={16} color={theme.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search employee or department..."
            placeholderTextColor={theme.textMuted}
            keyboardAppearance={theme.isDark ? 'dark' : 'light'}
            value={search}
            onChangeText={setSearch}
          />
          {Boolean(search) && (
            <Pressable onPress={() => setSearch('')} hitSlop={8}>
              <Ionicons name="close-circle" size={16} color={theme.textMuted} />
            </Pressable>
          )}
        </View>

        {/* Filter Chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterChipRow}>
          {[
            { id: 'all', label: `All (${totalEmployees})` },
            { id: 'present', label: `Present (${presentCount})` },
            { id: 'late', label: `Late (${lateCount})` },
            { id: 'wfh', label: `WFH (${wfhCount})` },
            { id: 'leave', label: `Leave (${leaveCount})` },
            ...(isWholeDayOff
              ? [{ id: 'off_day', label: `${offDayTitle} (${totalEmployees})` }]
              : [{ id: 'absent', label: `Absent (${actualAbsentCount})` }]),
          ].map((c) => (
            <Pressable
              key={c.id}
              onPress={() => {
                if (filter === c.id) return;
                setFilter(c.id);
              }}
              style={[styles.filterChip, filter === c.id && styles.filterChipActive]}
            >
              <Text style={[styles.filterChipText, filter === c.id && styles.filterChipTextActive]}>
                {c.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        {/* Employee Cards */}
        {filteredEmployees.length === 0 ? (
          <View style={styles.emptyAdminBox}>
            <Ionicons name="people-outline" size={32} color={theme.textMuted} />
            <Text style={styles.emptyAdminText}>No employees match this filter</Text>
          </View>
        ) : (
          filteredEmployees.map((emp) => {
            const cin = emp.check_in || emp.punch_in;
            const cout = emp.check_out || emp.punch_out;
            const isPres = Boolean(cin);
            const isLate = Boolean(emp.status === 'late' || (emp.status !== 'wfh' && emp.is_late));
            const isWfh = Boolean(emp.status === 'wfh' || emp.is_wfh_approved || emp.status_badge === 'WFH');
            const isLeave =
              ['sick_leave', 'casual_leave', 'annual_leave', 'unpaid_leave', 'short_leave', 'on_leave'].includes(
                String(emp.status || ''),
              ) ||
              emp.status_badge === 'Leave' ||
              emp.status_badge === 'Annual Leave' ||
              emp.status_badge === 'Sick Leave';
            const isCompleted = isPres && Boolean(cout);

            const isSundayOff = !isPres && !isWfh && !isLeave && (emp.status === 'sunday_off' || emp.status_badge === 'Sunday Off' || isSelectedSunday);
            const isFirstSatOff = !isPres && !isWfh && !isLeave && (emp.status === 'first_saturday_off' || emp.status_badge === '1st Sat Off' || isSelectedFirstSat);
            const isHoliday = !isPres && !isWfh && !isLeave && (emp.status === 'holiday' || emp.status_badge === 'Holiday' || String(emp.notes || '').toLowerCase().includes('holiday') || isHolidayDate);

            let statusLabel = 'Absent';
            let badgeBg = theme.roseBg;
            let badgeColor = theme.rose;

            if (isPres) {
              if (isLate) {
                statusLabel = 'Late';
                badgeBg = theme.roseBg;
                badgeColor = theme.rose;
              } else if (isCompleted) {
                statusLabel = 'Completed';
                badgeBg = theme.emeraldBg;
                badgeColor = theme.emerald;
              } else {
                statusLabel = 'On Time';
                badgeBg = theme.emeraldBg;
                badgeColor = theme.emerald;
              }
            } else if (isWfh) {
              statusLabel = 'W.F.H';
              badgeBg = theme.infoBg;
              badgeColor = theme.info;
            } else if (isLeave) {
              statusLabel = emp.status_badge || (emp.status === 'short_leave' ? 'Short Leave' : 'Leave');
              badgeBg = theme.violetBg;
              badgeColor = theme.violet;
            } else if (isSundayOff) {
              statusLabel = 'Sunday Off';
              badgeBg = theme.neutralBg;
              badgeColor = theme.textMuted;
            } else if (isFirstSatOff) {
              statusLabel = '1st Sat Off';
              badgeBg = theme.neutralBg;
              badgeColor = theme.textMuted;
            } else if (isHoliday) {
              statusLabel = (emp.notes && emp.notes !== 'Public Holiday' ? emp.notes : 'Holiday');
              badgeBg = theme.infoBg;
              badgeColor = theme.info;
            } else if (emp.status === 'awaiting_checkin' || emp.status_badge === 'Awaiting') {
              statusLabel = 'Awaiting';
              badgeBg = theme.neutralBg;
              badgeColor = theme.textMuted;
            }

            return (
              <Pressable
                key={emp.user_id}
                style={styles.empCard}
                onPress={
                  canAccessDailyLog(user)
                    ? () =>
                        router.push({
                          pathname: '/(tabs)/daily-log',
                          params: {
                            date: selectedDate,
                            userId: emp.user_id,
                            name: emp.employee_name,
                          },
                        } as any)
                    : undefined
                }
              >
                <View style={styles.empCardMain}>
                  <Avatar name={emp.employee_name} uri={emp.avatar_url} size={38} />
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <View style={styles.empNameRow}>
                      <Text style={styles.empName} numberOfLines={1}>
                        {emp.employee_name}
                      </Text>
                      <View style={[styles.empStatusBadge, { backgroundColor: badgeBg }]}>
                        <Text style={[styles.empStatusText, { color: badgeColor }]}>
                          {statusLabel}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.empDept}>{emp.department || 'General'} · {prettyRole(emp.role || 'employee')}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} style={{ marginLeft: 4 }} />
                </View>

                {/* Timings row */}
                <View style={styles.empTimingsRow}>
                  <View style={styles.empTimingItem}>
                    <Ionicons name="enter-outline" size={12} color={theme.textMuted} />
                    <Text style={styles.empTimingLabel}>In:</Text>
                    <Text style={[styles.empTimingValue, { color: isLate ? theme.rose : theme.emerald }]}>
                      {cin ? cin.substring(0, 5) : '—'}
                    </Text>
                  </View>

                  <View style={styles.empTimingItem}>
                    <Ionicons name="exit-outline" size={12} color={theme.textMuted} />
                    <Text style={styles.empTimingLabel}>Out:</Text>
                    <Text style={styles.empTimingValue}>
                      {cout ? cout.substring(0, 5) : '—'}
                    </Text>
                  </View>

                  {emp.work_hours && emp.work_hours !== '00:00' ? (
                    <View style={styles.empTimingItem}>
                      <Ionicons name="time-outline" size={12} color={theme.textMuted} />
                      <Text style={styles.empTimingLabel}>Hrs:</Text>
                      <Text style={[styles.empTimingValue, { color: theme.primary, fontWeight: '700' }]}>
                        {emp.work_hours}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </Pressable>
            );
          })
        )}
          </>
        )}
        <ModuleShortcutGrid shortcuts={layout.shortcuts} />
      </ScrollView>
    </SafeAreaView>
  );
}

export default function PunchOrOverviewScreen() {
  const { user } = useAuth();
  const layout = useMemo(() => resolveTabs(user), [user]);

  if (!layout.showHome && layout.landingHref) {
    return <Redirect href={layout.landingHref as any} />;
  }

  if (isAdmin(user?.role)) {
    return <AdminOverviewScreen />;
  }
  return <PunchScreen />;
}



const createStyles = (t: ThemeTokens) => ({
  safe: { flex: 1, backgroundColor: t.bg },
  centerScreen: { justifyContent: 'center' as const, alignItems: 'center' as const },
  loadingBox: { alignItems: 'center' as const, justifyContent: 'center' as const, padding: 32 },
  loadingTitle: { marginTop: 18, fontSize: 18, fontWeight: '800' as const, color: t.text },
  loadingSubtitle: { marginTop: 6, fontSize: 13, color: t.textMuted, textAlign: 'center' as const },
  scroll: { padding: 16, paddingBottom: 140 },
  header: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8, marginBottom: 18 },
  hi: { fontSize: 24, fontWeight: '700' as const, color: t.text },
  contextLine: {
    fontSize: 13.5,
    fontWeight: '500' as const,
    color: t.slate,
    lineHeight: 19,
  },
  verifyLabel: { fontSize: 12, fontWeight: '800' as const, color: t.slate, marginBottom: 8, letterSpacing: 0.3 },
  pills: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, marginBottom: 22 },
  pill: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
  },
  heroWrap: { alignItems: 'center' as const, marginBottom: 10 },
  hero: {
    width: 196,
    height: 196,
    borderRadius: 98,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: 16,
  },
  heroGlow: {
    shadowColor: t.primarySolid,
    shadowOpacity: t.isDark ? 0.55 : 0.45,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  heroText: { color: t.onPrimary, fontSize: 16, fontWeight: '800' as const, marginTop: 8, textAlign: 'center' as const },
  heroTimer: { color: t.heroMuted, fontWeight: '700' as const, marginTop: 6 },
  restCard: {
    backgroundColor: t.indigoBg,
    borderRadius: 18,
    padding: 20,
    alignItems: 'center' as const,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    marginBottom: 8,
  },
  restTitle: { marginTop: 10, fontSize: 16, fontWeight: '800' as const, color: t.primary, textAlign: 'center' as const },
  restBody: { marginTop: 8, fontSize: 13, color: t.slate, textAlign: 'center' as const, lineHeight: 18 },
  focusCard: {
    backgroundColor: t.heroBg,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: t.heroBorder,
    padding: 18,
    marginBottom: 16,
  },
  focusKicker: { color: t.heroMuted, fontSize: 12, fontWeight: '500' as const, marginBottom: 4 },
  focusTitle: { color: t.heroText, fontSize: 22, fontWeight: '700' as const, letterSpacing: -0.3 },
  focusMeta: { color: t.heroMuted, fontSize: 13, fontWeight: '500' as const, marginTop: 4, marginBottom: 12 },
  focusProgressTrack: {
    height: 6,
    borderRadius: 999,
    backgroundColor: t.heroTrack,
    overflow: 'hidden' as const,
    marginBottom: 12,
  },
  focusProgressFill: { height: '100%' as const, backgroundColor: t.heroFill, borderRadius: 999 },
  focusCta: {
    marginTop: 4,
    borderRadius: 14,
    paddingVertical: 12,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 8,
  },
  focusCtaText: { color: t.onPrimary, fontSize: 15, fontWeight: '700' as const },
  completedInline: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8, marginTop: 4 },
  completedInlineText: { color: '#A7F3D0', fontSize: 13, fontWeight: '600' as const, flex: 1 },
  homeOverview: { marginBottom: 16 },
  homeOverviewHead: { marginBottom: 10 },
  homeSectionTitle: { fontSize: 16, fontWeight: '700' as const, color: t.text },
  homeTile: {
    flex: 1,
    borderRadius: 20,
    borderWidth: 1,
    padding: 14,
  },
  homeTileLabel: { fontSize: 12, fontWeight: '500' as const, color: t.textMuted, marginBottom: 6 },
  homeTileValue: { fontSize: 22, fontWeight: '700' as const, color: t.text },
  scheduleCard: {
    backgroundColor: t.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: t.border,
    padding: 16,
    marginBottom: 8,
  },
  scheduleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: t.border,
    gap: 10,
  },
  scheduleDot: { width: 8, height: 8, borderRadius: 4 },
  scheduleLabel: { flex: 1, fontSize: 14, fontWeight: '500' as const, color: t.text },
  scheduleValue: { fontSize: 14, fontWeight: '700' as const, color: t.text },
  completedCard: {
    backgroundColor: t.emeraldBg,
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
    marginBottom: 8,
  },
  completedHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
  },
  completedIconBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: t.emeraldLight,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  completedTitle: {
    fontSize: 16,
    fontWeight: '800' as const,
    color: t.emeraldText,
  },
  completedSub: {
    fontSize: 12,
    color: t.emerald,
    marginTop: 2,
    fontWeight: '600' as const,
  },
  completedHoursPill: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    backgroundColor: t.card,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
  },
  completedHoursText: {
    fontSize: 13,
    fontWeight: '800' as const,
    color: t.emerald,
  },
  lockRow: { flexDirection: 'row' as const, justifyContent: 'center' as const, alignItems: 'center' as const, gap: 6, marginTop: 4 },
  footerLock: { color: t.textMuted, fontSize: 12, textAlign: 'center' as const },
  error: { color: t.rose, marginTop: 12, fontWeight: '600' as const, textAlign: 'center' as const },
  card: {
    marginTop: 22,
    backgroundColor: t.card,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: t.border,
  },
  cardHead: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, alignItems: 'center' as const, marginBottom: 14 },
  cardTitle: { fontWeight: '800' as const, color: t.text, fontSize: 16 },
  statusBadge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 4 },
  statusText: { fontSize: 11, fontWeight: '800' as const },
  timeline: { flexDirection: 'row' as const, alignItems: 'center' as const },
  timelineLine: { flex: 1, height: 2, backgroundColor: t.border, marginBottom: 22 },
  step: { alignItems: 'center' as const, width: 86 },
  dot: { width: 10, height: 10, borderRadius: 5, marginBottom: 8 },
  stepLabel: { fontSize: 11, color: t.textMuted, fontWeight: '700' as const },
  stepValue: { fontSize: 13, fontWeight: '800' as const, color: t.text, marginTop: 2 },
  trackerCard: {
    marginTop: 18,
    backgroundColor: t.surfaceSunken,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: t.border,
    overflow: 'hidden' as const,
  },
  trackerHead: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    marginBottom: 12,
    gap: 8,
  },
  trackerHeadLeft: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    minWidth: 0,
  },
  trackerHeadTitle: {
    flexShrink: 1,
    fontWeight: '800' as const,
    color: t.text,
    fontSize: 14,
  },
  trackerStatusBadge: {
    flexShrink: 1,
    maxWidth: '46%' as const,
  },
  trackerRow: {
    flexDirection: 'row' as const,
    alignItems: 'stretch' as const,
    justifyContent: 'space-between' as const,
    backgroundColor: t.card,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 6,
    borderWidth: 1,
    borderColor: t.border,
  },
  trackerCol: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: 2,
  },
  trackerLabelWrap: {
    height: 18,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    marginBottom: 4,
  },
  trackerLabel: {
    fontSize: 11,
    color: t.textMuted,
    fontWeight: '700' as const,
    textAlign: 'center' as const,
  },
  trackerValue: {
    fontSize: 13,
    fontWeight: '800' as const,
    color: t.text,
    textAlign: 'center' as const,
  },
  trackerHint: {
    marginTop: 10,
    fontSize: 11,
    color: t.textMuted,
    fontWeight: '600' as const,
    textAlign: 'center' as const,
    lineHeight: 15,
  },
  trackerSep: {
    width: 1,
    height: 26,
    alignSelf: 'center' as const,
    backgroundColor: t.border,
  },
  centerModalWrapper: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'center' as const,
    alignItems: 'stretch' as const,
    paddingHorizontal: 20,
  },
  backdropPressable: { ...StyleSheet.absoluteFill },
  centerCard: {
    width: '100%' as const,
    alignSelf: 'center' as const,
    maxWidth: 400,
    backgroundColor: t.surfaceElevated,
    borderRadius: 20,
    borderWidth: t.isDark ? 1 : 0,
    borderColor: t.borderStrong,
    padding: 18,
  },
  modalHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: 12,
  },
  reasonTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: '600' as const,
    color: t.text,
  },
  modalSubtitle: {
    color: t.textMuted,
    marginTop: 8,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400' as const,
  },
  modalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: t.neutralBg,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  reasonHint: {
    marginTop: 12,
    backgroundColor: t.indigoBg,
    borderWidth: t.isDark ? 1 : 0,
    borderColor: t.indigoBorder,
    borderRadius: 12,
    padding: 12,
  },
  reasonHintTitle: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: t.primary,
    marginBottom: 4,
  },
  reasonHintBody: {
    fontSize: 12,
    lineHeight: 17,
    color: t.indigoText,
    fontWeight: '400' as const,
  },
  centerInput: {
    marginTop: 14,
    height: 108,
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: t.text,
    textAlignVertical: 'top' as const,
    fontSize: 14,
    backgroundColor: t.inputBg,
  },
  modalSubmitBtn: {
    marginTop: 14,
    borderRadius: 14,
    minHeight: 48,
    paddingHorizontal: 16,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: t.emeraldSolid,
  },
  modalSubmitBtnText: {
    color: t.onPrimary,
    fontSize: 15,
    fontWeight: '600' as const,
    textAlign: 'center' as const,
  },
  reasonCancelBtn: {
    marginTop: 8,
    minHeight: 40,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  reasonCancelText: {
    color: t.textMuted,
    fontSize: 14,
    fontWeight: '500' as const,
    textAlign: 'center' as const,
  },
  adminScroll: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 140,
  },
  adminHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: 8,
    marginBottom: 18,
  },
  adminHeaderText: {
    flex: 1,
    minWidth: 0,
    paddingRight: 4,
  },
  logsHeaderBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    backgroundColor: t.indigoBg,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexShrink: 0,
  },
  logsHeaderBtnText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.primary,
  },
  adminGreeting: {
    fontSize: 24,
    fontWeight: '700' as const,
    color: t.text,
    letterSpacing: -0.3,
  },
  livePulseRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: t.emerald,
  },
  liveText: {
    fontSize: 12,
    fontWeight: '500' as const,
    color: t.emerald,
  },
  pendingActionBanner: {
    backgroundColor: t.indigoBg,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    borderRadius: 20,
    padding: 14,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    marginBottom: 18,
  },
  pendingActionLeft: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
    flex: 1,
  },
  pendingBadgeIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: t.primarySolid,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  pendingActionTitle: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.text,
  },
  pendingActionSub: {
    fontSize: 11.5,
    color: t.textMuted,
    marginTop: 2,
  },
  metricsContainer: {
    marginBottom: 16,
    gap: 10,
  },
  metricsRow: {
    flexDirection: 'row' as const,
    alignItems: 'stretch' as const,
    gap: 10,
    marginBottom: 10,
  },
  metricCard: {
    flex: 1,
    minHeight: 128,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 20,
    padding: 16,
    justifyContent: 'space-between' as const,
  },
  metricLabel: {
    fontSize: 12,
    fontWeight: '500' as const,
    color: t.textMuted,
    lineHeight: 16,
    minHeight: 32,
  },
  metricValue: {
    fontSize: 22,
    fontWeight: '700' as const,
    color: t.text,
  },
  metricTotal: {
    fontSize: 13,
    fontWeight: '500' as const,
    color: t.textMuted,
  },
  progressBarBg: {
    height: 6,
    borderRadius: 999,
    backgroundColor: t.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.75)',
    marginTop: 8,
    marginBottom: 6,
    overflow: 'hidden' as const,
  },
  progressBarFill: {
    height: '100%' as const,
    backgroundColor: t.emerald,
    borderRadius: 999,
  },
  metricFooter: {
    fontSize: 11,
    fontWeight: '500' as const,
    color: t.textMuted,
  },
  dualStatRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
  },
  dualStatCol: {
    flex: 1,
    alignItems: 'flex-start' as const,
  },
  dualStatNum: {
    fontSize: 18,
    fontWeight: '700' as const,
  },
  dualStatLabel: {
    fontSize: 11,
    fontWeight: '500' as const,
    color: t.textMuted,
    marginTop: 2,
  },
  mixCard: {
    backgroundColor: t.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: t.border,
    padding: 16,
    marginTop: 2,
  },
  mixTitle: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.text,
    marginBottom: 10,
  },
  mixLegend: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: 10,
    marginTop: 10,
  },
  mixLegendItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
  },
  mixDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  mixLegendText: {
    fontSize: 11,
    fontWeight: '500' as const,
    color: t.textMuted,
  },
  metricSep: {
    width: 1,
    height: 24,
    backgroundColor: t.border,
  },
  sectionHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    marginBottom: 10,
  },
  adminSectionTitle: {
    fontSize: 16,
    fontWeight: '700' as const,
    color: t.text,
  },
  adminSectionCount: {
    fontSize: 12,
    fontWeight: '500' as const,
    color: t.textMuted,
  },
  searchBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: t.inputBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.borderStrong,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    marginBottom: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: t.text,
  },
  filterChipRow: {
    gap: 6,
    paddingBottom: 14,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
  },
  filterChipActive: {
    backgroundColor: t.primarySolid,
    borderColor: t.primarySolid,
  },
  filterChipText: {
    fontSize: 11.5,
    fontWeight: '500' as const,
    color: t.slate,
  },
  filterChipTextActive: {
    color: t.onPrimary,
    fontWeight: '600' as const,
  },
  emptyAdminBox: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingVertical: 40,
    backgroundColor: t.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: t.border,
  },
  emptyAdminText: {
    marginTop: 8,
    fontSize: 13,
    color: t.textMuted,
  },
  empCard: {
    backgroundColor: t.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: t.border,
    padding: 14,
    marginBottom: 8,
  },
  empCardMain: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
  },
  empNameRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
  },
  empName: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.text,
    flex: 1,
    marginRight: 6,
  },
  empStatusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  empStatusText: {
    fontSize: 10.5,
    fontWeight: '600' as const,
  },
  empDept: {
    fontSize: 11.5,
    color: t.textMuted,
    marginTop: 2,
  },
  empTimingsRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: t.borderSubtle,
  },
  empTimingItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 3,
  },
  empTimingLabel: {
    fontSize: 10.5,
    color: t.textMuted,
    fontWeight: '600' as const,
  },
  empTimingValue: {
    fontSize: 11,
    fontWeight: '700' as const,
    color: t.text,
  },
  dateSelectorCard: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    backgroundColor: t.card,
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: t.border,
  },
  dateNavArrow: {
    width: 34,
    height: 34,
    borderRadius: 9,
    backgroundColor: t.neutralBg,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  dateCenterBtn: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    paddingHorizontal: 8,
  },
  dateCenterText: {
    fontSize: 13,
    fontWeight: '800' as const,
    color: t.text,
  },
  todayJumpBadge: {
    backgroundColor: t.primarySolid,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    marginLeft: 4,
  },
  todayJumpText: {
    color: t.onPrimary,
    fontSize: 10.5,
    fontWeight: '800' as const,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'flex-end' as const,
  },
  modalContent: {
    backgroundColor: t.surfaceElevated,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: t.isDark ? 1 : 0,
    borderColor: t.borderStrong,
    paddingBottom: 28,
  },
  modalHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: t.text,
  },
  modalDoneBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  modalDoneText: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: t.primary,
  },
  datePickerBox: {
    paddingHorizontal: 16,
    paddingTop: 8,
    backgroundColor: t.surfaceElevated,
    minHeight: 330,
    justifyContent: 'center' as const,
  },
  inlineDatePicker: {
    height: 330,
    width: '100%' as const,
    backgroundColor: t.surfaceElevated,
  },
});

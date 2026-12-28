import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Clock } from 'lucide-react';
import type { TodayAttendanceResponse } from '../types/attendance';
import { attendanceService } from '../services/attendanceService';
import { useToast } from '../context/ToastContext';
import { geoErrorMessage, getBrowserLocation, isLikelyMobile } from '../utils/geolocation';
import {
  GEOFENCE_RADIUS_METERS,
  classifyGpsFix,
  haversineMeters,
} from '../constants/officeLocation';
import { CustomSelect } from '../components/ui/CustomSelect';
import { Button } from '../components/ui/button';
import { FormDialog, FormDialogHeader, FormDialogBody } from '../components/ui/FormDialogLayout';
import { FormFooter } from '../components/ui/FormFooter';
import {
  computeCheckoutGateType,
  formatNowHhMm,
  getServerNow,
  provisionalNetWorkMinutes,
  syncServerClockFromTimestamp,
} from '../utils/liveNetWorkHours';

export const OVERTIME_CATEGORY_OPTIONS = [
  { value: 'client_deadline', label: 'Client deadline' },
  { value: 'deployment', label: 'Deployment / release' },
  { value: 'meeting', label: 'Meeting ran late' },
  { value: 'other', label: 'Other' },
];

export const EARLY_CHECKOUT_CATEGORY_OPTIONS = [
  { value: 'personal', label: 'Personal' },
  { value: 'appointment', label: 'Appointment' },
  { value: 'short_leave', label: 'Looks like short leave' },
  { value: 'other', label: 'Other' },
];

const formatDistance = (meters: number | null): string => {
  if (meters === null || meters === undefined) return '--';
  if (meters < 1000) {
    return `${meters}m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
};

const formatAccuracy = (meters: number | null | undefined): string => {
  if (meters == null || !Number.isFinite(meters)) return '';
  if (meters >= 1000) return ` ±${(meters / 1000).toFixed(1)} km`;
  return ` ±${Math.round(meters)}m`;
};

export function usePunchFlow(
  todayData: TodayAttendanceResponse | null,
  onRefresh: () => void
) {
  const { addToast } = useToast();

  const [coords, setCoords] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [isCapturingGps, setIsCapturingGps] = useState<boolean>(false);
  const [distanceMeters, setDistanceMeters] = useState<number | null>(null);

  const [officeLat, setOfficeLat] = useState<number | null>(todayData?.office_latitude ?? null);
  const [officeLng, setOfficeLng] = useState<number | null>(todayData?.office_longitude ?? null);
  const [geofenceLimitMeters, setGeofenceLimitMeters] = useState(
    todayData?.geofence_radius_meters ?? GEOFENCE_RADIUS_METERS
  );

  useEffect(() => {
    if (todayData?.office_latitude && todayData?.office_longitude) {
      setOfficeLat(todayData.office_latitude);
      setOfficeLng(todayData.office_longitude);
    }
    if (todayData?.geofence_radius_meters) {
      setGeofenceLimitMeters(todayData.geofence_radius_meters);
    }
  }, [todayData?.office_latitude, todayData?.office_longitude, todayData?.geofence_radius_meters]);

  useEffect(() => {
    if (todayData?.office_latitude && todayData?.office_longitude) return;
    attendanceService
      .getSecuritySettings()
      .then((sec) => {
        if (sec?.office_latitude && sec?.office_longitude) {
          setOfficeLat(sec.office_latitude);
          setOfficeLng(sec.office_longitude);
        }
        if (sec?.geofence_radius_meters) {
          setGeofenceLimitMeters(sec.geofence_radius_meters);
        }
      })
      .catch(() => {});
  }, [todayData?.office_latitude, todayData?.office_longitude]);

  const captureGPS = useCallback(
    (showToast: boolean = false) => {
      const request = getBrowserLocation();
      setIsCapturingGps(true);
      setGeoError(null);

      void request
        .then((fix) => {
          setCoords(fix);
          const dist =
            officeLat != null && officeLng != null
              ? haversineMeters(fix.lat, fix.lng, officeLat, officeLng)
              : null;
          setDistanceMeters(dist);
          setIsCapturingGps(false);
          if (showToast) {
            if (dist != null) {
              const quality = classifyGpsFix(dist, fix.accuracy, geofenceLimitMeters);
              addToast(
                quality === 'in_range'
                  ? 'GPS in range'
                  : quality === 'out_of_range'
                  ? 'GPS out of range'
                  : 'Location too coarse',
                `Coordinates: ${fix.lat.toFixed(4)}, ${fix.lng.toFixed(4)} (${formatDistance(dist)} to HQ${formatAccuracy(fix.accuracy)})`,
                quality === 'in_range' ? 'success' : 'info'
              );
            } else {
              addToast(
                'GPS location acquired',
                `Coordinates captured (${formatAccuracy(fix.accuracy)}). Office proximity will be verified on punch.`,
                'success'
              );
            }
          }
        })
        .catch((error) => {
          const msg = geoErrorMessage(error);
          setGeoError(msg);
          setIsCapturingGps(false);
          if (showToast) {
            addToast('GPS refresh failed', msg, 'error');
          }
        });
    },
    [officeLat, officeLng, geofenceLimitMeters, addToast]
  );

  useEffect(() => {
    if (todayData?.is_off_day) return;
    if (isLikelyMobile()) {
      setGeoError('Tap Allow location so this phone can use GPS.');
      return;
    }
    captureGPS(false);
  }, [captureGPS, todayData?.is_off_day]);

  const record = todayData?.record;
  const shift = todayData?.shift;
  const isWfh = useMemo(() => {
    if (record) {
      return record.status === 'wfh' || Boolean(record.is_wfh);
    }
    return Boolean(todayData?.is_wfh_approved);
  }, [record, todayData?.is_wfh_approved]);

  const punchIn =
    record?.punch_in ||
    (record as any)?.check_in ||
    todayData?.punch_status?.check_in_time ||
    null;
  const punchOut =
    record?.punch_out ||
    (record as any)?.check_out ||
    todayData?.punch_status?.check_out_time ||
    null;
  const isCheckedIn = Boolean(punchIn || todayData?.punch_status?.is_checked_in);
  const isCheckedOut = Boolean(
    punchOut ||
      (todayData?.punch_status &&
        !todayData.punch_status.is_checked_in &&
        Boolean(punchIn) &&
        Boolean(todayData.punch_status.check_out_time))
  );
  const windowClosed = Boolean(todayData?.shift_ended) && !isCheckedIn;
  const isAbsentLocked = windowClosed;
  const checkInClosed =
    isAbsentLocked ||
    todayData?.can_punch_in === false ||
    todayData?.punch_status?.can_check_in === false;
  const isOffDay = Boolean(todayData?.is_off_day);
  const offDayLabel = todayData?.off_day_label || 'Official rest day';
  const enforceIp = todayData?.enforce_ip_whitelist ?? true;
  const enforceGps = todayData?.enforce_gps_geofence ?? true;

  const [isSubmitting, setIsSubmitting] = useState(false);
  /** Sync lock — React state alone cannot stop a double-click before re-render. */
  const submittingRef = useRef(false);
  const [varianceOpen, setVarianceOpen] = useState(false);
  const [varianceReason, setVarianceReason] = useState('');
  const [varianceCategory, setVarianceCategory] = useState('');
  const [verificationStep, setVerificationStep] = useState<string>('');

  const wifiOk = isWfh || !enforceIp || todayData?.is_ip_verified === true;
  const gpsQuality =
    coords != null && distanceMeters != null
      ? classifyGpsFix(distanceMeters, coords.accuracy, geofenceLimitMeters)
      : coords != null
      ? 'in_range'
      : 'coarse';
  const gpsInRange =
    isWfh || !enforceGps || (coords != null && (distanceMeters == null || gpsQuality === 'in_range'));
  const gpsClearlyOutOfRange =
    !isWfh && enforceGps && distanceMeters != null && gpsQuality === 'out_of_range';
  const gpsCoarse =
    !isWfh && enforceGps && coords != null && distanceMeters != null && gpsQuality === 'coarse';
  const securityBlocksCheckIn = !isWfh && !wifiOk && !gpsInRange;

  const waitForGps = (): Promise<{ lat: number; lng: number; accuracy: number }> =>
    getBrowserLocation();

  const handleCheckIn = async () => {
    if (submittingRef.current) return;
    try {
      if (isOffDay) {
        addToast('Rest day', `${offDayLabel}. Check-in is not required.`, 'info');
        return;
      }
      if (checkInClosed) {
        addToast(
          'Shift closed',
          `Your shift ended at ${shift?.end_time || 'end of day'}. Check-in is no longer available.`,
          'error'
        );
        return;
      }

      submittingRef.current = true;
      setIsSubmitting(true);

      let nextCoords = coords;
      let nextDistance = distanceMeters;
      if (!isWfh && enforceGps) {
        setVerificationStep('Capturing GPS location...');
        try {
          const fresh = await waitForGps();
          nextCoords = fresh;
          nextDistance =
            officeLat != null && officeLng != null
              ? haversineMeters(fresh.lat, fresh.lng, officeLat, officeLng)
              : null;
          setCoords(fresh);
          setDistanceMeters(nextDistance);
          setGeoError(null);
        } catch (gpsErr) {
          const msg = geoErrorMessage(gpsErr);
          setGeoError(msg);
          nextCoords = null;
          nextDistance = null;
        }
      }

      const quality =
        nextCoords != null && nextDistance != null
          ? classifyGpsFix(nextDistance, nextCoords.accuracy, geofenceLimitMeters)
          : nextCoords != null
          ? 'in_range'
          : 'coarse';

      if (!isWfh && enforceGps && nextDistance != null && quality === 'out_of_range' && !wifiOk) {
        addToast(
          'Out of office range',
          `You are ${formatDistance(nextDistance)} from the office (limit ${geofenceLimitMeters}m). Check-in blocked.`,
          'error'
        );
        return;
      }

      const gpsOk = !enforceGps || (nextCoords != null && (nextDistance == null || quality === 'in_range'));
      const coordsToSend =
        nextCoords != null && (nextDistance == null || quality === 'in_range') ? nextCoords : null;

      if (!isWfh && !wifiOk && !gpsOk) {
        addToast(
          'Office Wi-Fi or location required',
          'Connect to office Wi-Fi, or allow location while you are at the office, then try again.',
          'error'
        );
        return;
      }

      if (!isWfh && !gpsOk && wifiOk) {
        addToast(
          'Checking in via office Wi-Fi',
          quality === 'out_of_range'
            ? 'Phone location missed the office pin. Office network is verified, so check-in will continue.'
            : quality === 'coarse' && nextCoords
            ? 'Browser location is too coarse to prove you are at the office. Office network is verified, so check-in will continue.'
            : 'This browser could not get GPS. Office network is verified, so check-in will continue.',
          'info'
        );
      }

      setVerificationStep('Verifying Wi-Fi & Office IP...');
      await new Promise((resolve) => setTimeout(resolve, 200));
      setVerificationStep('Verifying Office GPS Geofence...');
      await new Promise((resolve) => setTimeout(resolve, 200));
      setVerificationStep('Recording Check-In Punch...');
      await attendanceService.checkIn({
        latitude: coordsToSend?.lat,
        longitude: coordsToSend?.lng,
        accuracy_meters: coordsToSend?.accuracy,
        gps_captured_at: coordsToSend ? new Date().toISOString() : undefined,
        notes: isWfh
          ? 'WFH Approved Check-In'
          : coordsToSend
          ? 'Office Check-In'
          : quality === 'coarse' && nextCoords
          ? 'Office Check-In (Wi-Fi verified, GPS too coarse)'
          : 'Office Check-In (Wi-Fi verified, GPS unavailable)',
      });

      addToast('Checked in', 'Your punch-in time has been logged.', 'success');
      onRefresh();
    } catch (err: any) {
      addToast('Check-in failed', err.message || 'Could not verify attendance punch.', 'error');
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
      setVerificationStep('');
    }
  };

  const [nowTick, setNowTick] = useState(() => getServerNow().getTime());

  useEffect(() => {
    const ps = todayData?.punch_status;
    if (!ps?.is_checked_in || !ps.check_in_time || ps.active_duration_seconds == null) return;
    const recDate = (todayData?.record?.date || '').slice(0, 10);
    const cinMatch = String(ps.check_in_time).match(/^(\d{1,2}):(\d{2})/);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recDate) || !cinMatch) return;
    const hhmm = `${cinMatch[1].padStart(2, '0')}:${cinMatch[2]}`;
    const inUtcMs = Date.parse(`${recDate}T${hhmm}:00+05:00`);
    if (Number.isFinite(inUtcMs)) {
      syncServerClockFromTimestamp(inUtcMs + ps.active_duration_seconds * 1000);
      setNowTick(getServerNow().getTime());
    }
  }, [
    todayData?.punch_status?.is_checked_in,
    todayData?.punch_status?.check_in_time,
    todayData?.punch_status?.active_duration_seconds,
    todayData?.record?.date,
  ]);

  useEffect(() => {
    if (!isCheckedIn || isCheckedOut) return;
    const id = window.setInterval(() => setNowTick(getServerNow().getTime()), 10000);
    return () => window.clearInterval(id);
  }, [isCheckedIn, isCheckedOut]);

  const [overrideGateType, setOverrideGateType] = useState<'overtime' | 'undertime' | null>(null);

  const computeLiveGateType = useCallback((): 'none' | 'overtime' | 'undertime' => {
    if (!shift?.end_time) return (todayData?.checkout_gate?.type as any) || 'none';
    const punchInStr = punchIn ? (typeof punchIn === 'string' ? punchIn : String(punchIn)) : null;
    const isShortLeave = record?.status === 'short_leave' || Boolean((record as any)?.is_short_leave);

    return computeCheckoutGateType({
      shiftStart: shift.start_time,
      shiftEnd: shift.end_time,
      breakDurationMinutes: shift.break_duration_minutes,
      breakStart: shift.break_start_time,
      breakEnd: shift.break_end_time,
      isNightShift: Boolean(shift.is_night_shift),
      overtimeBufferMinutes: shift.overtime_buffer_minutes ?? todayData?.checkout_gate?.overtime_buffer_minutes ?? 5,
      undertimeBufferMinutes: shift.undertime_buffer_minutes ?? todayData?.checkout_gate?.undertime_buffer_minutes ?? 5,
      punchIn: punchInStr,
      currentTime: formatNowHhMm(new Date(nowTick)),
      isShortLeave,
      countFromActualCheckIn: Boolean(todayData?.count_from_actual_check_in),
      skipUndertimeAfter: todayData?.relaxed_leave_from,
    });
  }, [shift, todayData?.checkout_gate, todayData?.count_from_actual_check_in, todayData?.relaxed_leave_from, record?.status, (record as any)?.is_short_leave, punchIn, nowTick]);

  const checkoutGate = todayData?.checkout_gate;
  const gateType = overrideGateType || computeLiveGateType();
  const needsVarianceReason = gateType === 'overtime' || gateType === 'undertime';

  const isAlreadyCheckedOutError = (message: string) =>
    /already checked out/i.test(message || '');

  const submitCheckOut = async (reason?: string, category?: string) => {
    if (submittingRef.current) return;
    try {
      submittingRef.current = true;
      setIsSubmitting(true);

      let coordsToSend: { lat: number; lng: number; accuracy: number } | null = null;
      if (!isWfh && enforceGps) {
        setVerificationStep('Capturing GPS location...');
        try {
          const fresh = await waitForGps();
          const dist =
            officeLat != null && officeLng != null
              ? haversineMeters(fresh.lat, fresh.lng, officeLat, officeLng)
              : null;
          setCoords(fresh);
          setDistanceMeters(dist);
          setGeoError(null);
          const quality = dist != null ? classifyGpsFix(dist, fresh.accuracy, geofenceLimitMeters) : 'in_range';
          if (dist != null && quality === 'out_of_range' && !wifiOk) {
            addToast(
              'Out of office range',
              `You are ${formatDistance(dist)} from the office (limit ${geofenceLimitMeters}m). Check-out blocked.`,
              'error'
            );
            return;
          }
          if (dist == null || quality === 'in_range') {
            coordsToSend = fresh;
          }
        } catch (gpsErr) {
          setGeoError(geoErrorMessage(gpsErr));
        }
      }

      if (!isWfh && !wifiOk && !coordsToSend) {
        addToast(
          'Office Wi-Fi or location required',
          'Connect to office Wi-Fi, or allow location while you are at the office, then try again.',
          'error'
        );
        return;
      }

      setVerificationStep('Submitting check-out punch...');
      await attendanceService.checkOut({
        latitude: coordsToSend?.lat,
        longitude: coordsToSend?.lng,
        accuracy_meters: coordsToSend?.accuracy,
        gps_captured_at: coordsToSend ? new Date().toISOString() : undefined,
        notes: 'Shift check-out',
        variance_reason: reason || undefined,
        variance_category: category || undefined,
      });
      setVarianceOpen(false);
      setVarianceReason('');
      setVarianceCategory('');
      setOverrideGateType(null);
      addToast('Checked out', 'Your shift has ended and timesheet calculated.', 'success');
      onRefresh();
    } catch (err: any) {
      const errMsg = String(err?.message || '');
      const isOt =
        errMsg.toLowerCase().includes('reason for overtime') ||
        (errMsg.toLowerCase().includes('overtime') && errMsg.toLowerCase().includes('reason'));
      const isUt =
        errMsg.toLowerCase().includes('reason for leaving early') ||
        errMsg.toLowerCase().includes('reason for undertime') ||
        (errMsg.toLowerCase().includes('leaving early') && errMsg.toLowerCase().includes('reason'));

      if (isOt) {
        setOverrideGateType('overtime');
        setVarianceOpen(true);
        addToast('Overtime reason required', 'Please provide details of overtime work to complete check-out.', 'info');
        return;
      }
      if (isUt) {
        setOverrideGateType('undertime');
        setVarianceOpen(true);
        addToast('Early departure reason required', 'Please enter a reason to complete check-out.', 'info');
        return;
      }
      if (isAlreadyCheckedOutError(errMsg)) {
        // Parallel/double submit: first request already saved the punch-out.
        setVarianceOpen(false);
        setVarianceReason('');
        setVarianceCategory('');
        setOverrideGateType(null);
        addToast('Checked out', 'Your shift has ended and timesheet calculated.', 'success');
        onRefresh();
        return;
      }
      addToast('Check-out failed', err.message || 'Could not record check-out.', 'error');
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
      setVerificationStep('');
    }
  };

  const handleCheckOut = async () => {
    const liveGate = computeLiveGateType();
    if (liveGate === 'overtime' || liveGate === 'undertime') {
      setOverrideGateType(liveGate);
      setVarianceOpen(true);
      return;
    }
    if (needsVarianceReason) {
      setVarianceOpen(true);
      return;
    }
    await submitCheckOut();
  };

  const elapsedAtWork = useMemo(() => {
    if (isCheckedOut) {
      const punchInStr = punchIn ? (typeof punchIn === 'string' ? punchIn : String(punchIn)) : null;
      const punchOutStr = punchOut ? (typeof punchOut === 'string' ? punchOut : String(punchOut)) : null;
      // Relaxed / cricket day: always prefer actual in→out so a stale stored
      // clamp to shift start cannot show "2h 21m" when the person arrived early.
      if (todayData?.count_from_actual_check_in && punchInStr && punchOutStr) {
        const netMinutes = provisionalNetWorkMinutes({
          checkIn: punchInStr,
          checkOut: punchOutStr,
          shiftStart: shift?.start_time,
          shiftEnd: shift?.end_time,
          breakDurationMinutes: shift?.break_duration_minutes ?? 0,
          breakStart: shift?.break_start_time,
          breakEnd: shift?.break_end_time,
          isNightShift: Boolean(shift?.is_night_shift),
          countFromActualCheckIn: true,
        });
        const hrs = Math.floor(netMinutes / 60);
        const mins = netMinutes % 60;
        return `${hrs}h ${mins}m`;
      }
      const workMins = record?.working_hours_minutes ?? 0;
      if (workMins > 0) {
        const hrs = Math.floor(workMins / 60);
        const mins = workMins % 60;
        return `${hrs}h ${mins}m`;
      }
      if (record?.work_duration_formatted) {
        const parts = record.work_duration_formatted.split(':').map(Number);
        if (!isNaN(parts[0]) && !isNaN(parts[1])) return `${parts[0]}h ${parts[1]}m`;
      }
      return '0h 0m';
    }
    if (!isCheckedIn || !punchIn) return '—';

    // Use provisionalNetWorkMinutes which automatically deducts unpaid break duration
    // (e.g. pauses progress during 1:15 - 2:15 break window for standard shift)
    const punchInStr = typeof punchIn === 'string' ? punchIn : String(punchIn);
    const netMinutes = provisionalNetWorkMinutes({
      checkIn: punchInStr,
      checkOut: formatNowHhMm(new Date(nowTick)),
      shiftStart: shift?.start_time,
      shiftEnd: shift?.end_time,
      breakDurationMinutes: shift?.break_duration_minutes ?? 60,
      breakStart: shift?.break_start_time,
      breakEnd: shift?.break_end_time,
      isNightShift: Boolean(shift?.is_night_shift),
      countFromActualCheckIn: Boolean(todayData?.count_from_actual_check_in),
    });

    const hrs = Math.floor(netMinutes / 60);
    const mins = netMinutes % 60;
    return `${hrs}h ${mins}m`;
  }, [isCheckedIn, isCheckedOut, punchIn, punchOut, record?.working_hours_minutes, record?.work_duration_formatted, shift, nowTick, todayData?.count_from_actual_check_in]);

  const renderVarianceModal = () => {
    return (
      <FormDialog
        isOpen={varianceOpen}
        onClose={() => {
          setVarianceOpen(false);
          setOverrideGateType(null);
        }}
        maxWidth="md"
      >
        <FormDialogHeader
          title={gateType === 'overtime' ? 'Overtime reason required' : 'Early check-out reason'}
          subtitle={
            checkoutGate?.message ||
            (gateType === 'overtime'
              ? `Your shift ended at ${shift?.end_time || '18:30'}. ${shift?.overtime_buffer_minutes ?? 5} minutes grace is granted without reason, but overtime beyond the buffer requires an explanation for HR.`
              : `You are leaving before ${shift?.end_time || '18:30'}. Enter the reason.`)
          }
          icon={gateType === 'overtime' ? <Clock className="w-5 h-5 text-accent-text" /> : undefined}
          onClose={() => {
            setVarianceOpen(false);
            setOverrideGateType(null);
          }}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (varianceReason.trim().length < 3) return;
            void submitCheckOut(varianceReason.trim(), varianceCategory || undefined);
          }}
          className="flex flex-col flex-1 min-h-0"
        >
          <FormDialogBody className="space-y-3">
            <div>
              <CustomSelect
                label="Category"
                value={varianceCategory}
                onChange={setVarianceCategory}
                options={gateType === 'overtime' ? OVERTIME_CATEGORY_OPTIONS : EARLY_CHECKOUT_CATEGORY_OPTIONS}
                placeholder="Select (optional)"
              />
            </div>
            {gateType === 'overtime' && (
              <div className="p-3 rounded-md bg-subtle border border-border text-small text-fg space-y-1">
                <p className="font-semibold flex items-center gap-1.5 text-accent-text text-small">
                  <Clock className="w-3.5 h-3.5 shrink-0" /> Overtime work summary
                </p>
                <p className="text-fg-muted leading-relaxed">
                  Please provide specific details about the work you did during this overtime (e.g. ticket IDs, features completed, bugs fixed, or client meetings).
                </p>
              </div>
            )}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-small font-medium text-fg">Reason / task summary</label>
                <span className="text-small text-fg-muted">{varianceReason.trim().length} chars</span>
              </div>
              <textarea
                required
                minLength={5}
                rows={3}
                value={varianceReason}
                onChange={(e) => setVarianceReason(e.target.value)}
                placeholder={
                  gateType === 'overtime'
                    ? 'Detailed breakdown of work accomplished during overtime (e.g. Fixed PR #104, deployed fix to production, attended client sync)...'
                    : 'Enter a reason for early departure...'
                }
                className="w-full px-3 py-2 rounded-md bg-surface border border-border-strong text-ui text-fg placeholder:text-fg-faint focus:focus-ring outline-none"
              />
            </div>
          </FormDialogBody>

          <FormFooter>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setVarianceOpen(false);
                setOverrideGateType(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              size="sm"
              disabled={isSubmitting || varianceReason.trim().length < 3}
              loading={isSubmitting}
            >
              Confirm check out
            </Button>
          </FormFooter>
        </form>
      </FormDialog>
    );
  };

  return {
    isWfh,
    isCheckedIn,
    isCheckedOut,
    punchIn,
    punchOut,
    isOffDay,
    offDayLabel,
    isAbsentLocked,
    checkInClosed,
    enforceIp,
    enforceGps,
    coords,
    geoError,
    isCapturingGps,
    distanceMeters,
    officeLat,
    officeLng,
    geofenceLimitMeters,
    wifiOk,
    gpsQuality,
    gpsInRange,
    gpsClearlyOutOfRange,
    gpsCoarse,
    securityBlocksCheckIn,
    isSubmitting,
    verificationStep,
    captureGPS,
    handleCheckIn,
    handleCheckOut,
    submitCheckOut,
    varianceOpen,
    setVarianceOpen,
    varianceReason,
    setVarianceReason,
    varianceCategory,
    setVarianceCategory,
    gateType,
    needsVarianceReason,
    renderVarianceModal,
    elapsedAtWork,
    record,
    shift,
  };
}

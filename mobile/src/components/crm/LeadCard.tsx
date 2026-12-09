import React, { memo } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useThemedStyles, type ThemeTokens } from '../../theme';
import type { CrmLead } from '../../types/crm';
import { formatCrmStage, formatLeadOutcome, getOutreachStatus, titleCaseName } from '../../ui/format';
import { formatFollowUpStamp } from '../../lib/followUpBuckets';

interface LeadCardProps {
  lead: CrmLead;
  onPress: () => void;
  onWhatsApp: (lead: CrmLead) => void;
  onCall: (lead: CrmLead) => void;
  onClaim?: (lead: CrmLead) => void;
  onChangeStage?: (lead: CrmLead) => void;
}

export const LeadCard: React.FC<LeadCardProps> = memo(({
  lead,
  onPress,
  onWhatsApp,
  onCall,
  onClaim,
  onChangeStage,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const isUnassigned = !lead.assigned_to;
  const isClosed = Boolean(lead.outcome);
  const outreach = getOutreachStatus(lead);

  let slaText: string | null = null;
  let slaCritical = false;

  if (!isClosed && !lead.contacted && !lead.whatsapp_opened_at) {
    const startStr = lead.assigned_at || lead.created_at;
    if (startStr) {
      const elapsedMins = Math.floor((Date.now() - new Date(startStr).getTime()) / 60000);
      if (elapsedMins >= 15) {
        slaText = `${elapsedMins}m`;
        slaCritical = true;
      } else if (elapsedMins >= 0) {
        slaText = `${elapsedMins}m`;
      }
    }
  }

  return (
    <TouchableOpacity style={styles.card} activeOpacity={0.7} onPress={onPress}>
      <View style={styles.headerRow}>
        <View style={styles.titleContainer}>
          <Text style={styles.name} numberOfLines={1}>
            {titleCaseName(lead.name)}
          </Text>
          <Text style={styles.company} numberOfLines={1}>
            {[lead.company, lead.city].filter(Boolean).join(' · ') || 'Direct Inbound'}
          </Text>
        </View>

        <View style={styles.badgeContainer}>
          {lead.outcome ? (
            <View
              style={[
                styles.outcomeBadge,
                lead.outcome === 'won' ? styles.wonBadge : styles.lostBadge,
              ]}
            >
              <Text
                style={[
                  styles.outcomeText,
                  lead.outcome === 'won' ? styles.wonText : styles.lostText,
                ]}
              >
                {formatLeadOutcome(lead.outcome)}
              </Text>
            </View>
          ) : onChangeStage ? (
            <TouchableOpacity
              style={styles.stageBadgeBtn}
              onPress={(e) => {
                e.stopPropagation();
                onChangeStage(lead);
              }}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityLabel={`Change stage: current ${formatCrmStage(lead.stage)}`}
            >
              <Text style={styles.stageText}>{formatCrmStage(lead.stage)}</Text>
              <Ionicons name="chevron-down" size={11} color={theme.primary} style={{ marginLeft: 3 }} />
            </TouchableOpacity>
          ) : (
            <View style={styles.stageBadge}>
              <Text style={styles.stageText}>{formatCrmStage(lead.stage)}</Text>
            </View>
          )}
        </View>
      </View>

      <View style={styles.tagsRow}>
        {lead.next_follow_up_at ? (
          <View style={styles.metaChip}>
            <Text style={styles.metaChipText}>{formatFollowUpStamp(lead.next_follow_up_at)}</Text>
          </View>
        ) : null}
        <View style={styles.metaChip}>
          <Text style={styles.metaChipText}>{titleCaseName(lead.source) || 'Lead'}</Text>
        </View>

        {lead.service ? (
          <View style={styles.metaChip}>
            <Text style={styles.metaChipText} numberOfLines={1}>
              {lead.service}
            </Text>
          </View>
        ) : null}

        {lead.meeting ? (
          <View
            style={[
              styles.meetingChip,
              lead.meeting.status === 'canceled'
                ? styles.meetingCanceledChip
                : styles.meetingActiveChip,
            ]}
          >
            <Ionicons
              name="videocam-outline"
              size={11}
              color={lead.meeting.status === 'canceled' ? theme.rose : theme.emerald}
            />
            <Text
              style={[
                styles.meetingChipText,
                lead.meeting.status === 'canceled'
                  ? styles.meetingCanceledText
                  : styles.meetingActiveText,
              ]}
              numberOfLines={1}
            >
              {lead.meeting.status === 'canceled'
                ? 'Meeting canceled'
                : lead.meeting.start_time
                  ? `${new Date(lead.meeting.start_time).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                    })} ${new Date(lead.meeting.start_time).toLocaleTimeString(undefined, {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`
                  : lead.meeting.slot_time || 'Meeting'}
            </Text>
          </View>
        ) : null}

        {!isClosed ? (
          <View
            style={[
              styles.outreachChip,
              outreach.tone === 'emerald'
                ? styles.outreachDone
                : outreach.tone === 'amber'
                  ? styles.outreachOpen
                  : styles.outreachPending,
            ]}
          >
            <Text
              style={[
                styles.outreachText,
                outreach.tone === 'emerald'
                  ? styles.outreachDoneText
                  : outreach.tone === 'amber'
                    ? styles.outreachOpenText
                    : styles.outreachPendingText,
              ]}
            >
              {outreach.label}
            </Text>
          </View>
        ) : null}

        {slaText ? (
          <View style={[styles.slaChip, slaCritical ? styles.slaCriticalChip : styles.slaWarningChip]}>
            <Ionicons
              name={slaCritical ? 'alert-circle' : 'time-outline'}
              size={11}
              color={slaCritical ? theme.rose : theme.amber}
            />
            <Text
              style={[
                styles.slaChipText,
                slaCritical ? styles.slaCriticalText : styles.slaWarningText,
              ]}
            >
              {slaText}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.actionRow}>
        <View style={styles.assigneeContainer}>
          <Ionicons
            name={isUnassigned ? 'help-circle-outline' : 'person-circle-outline'}
            size={16}
            color={isUnassigned ? theme.amber : theme.textMuted}
          />
          <Text
            style={[styles.assigneeText, isUnassigned ? styles.unassignedText : null]}
            numberOfLines={1}
          >
            {isUnassigned ? 'Unassigned' : titleCaseName(lead.assigned_to_name) || 'Assigned'}
          </Text>
        </View>

        <View style={styles.buttonsContainer}>
          {!isClosed && isUnassigned && onClaim ? (
            <TouchableOpacity
              style={styles.claimButton}
              onPress={() => onClaim(lead)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.claimButtonText}>Claim</Text>
            </TouchableOpacity>
          ) : null}

          {!isClosed && lead.phone_valid ? (
            <>
              <TouchableOpacity
                style={styles.iconAction}
                onPress={() => onWhatsApp(lead)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel="WhatsApp"
              >
                <Ionicons name="logo-whatsapp" size={18} color={theme.emerald} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.iconAction}
                onPress={() => onCall(lead)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel="Call"
              >
                <Ionicons name="call" size={17} color={theme.primary} />
              </TouchableOpacity>
            </>
          ) : !isClosed ? (
            <Text style={styles.noPhoneText}>No phone</Text>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
});

LeadCard.displayName = 'LeadCard';

const createStyles = (t: ThemeTokens) => ({
  card: {
    backgroundColor: t.card,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: t.border,
  },
  headerRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'flex-start' as const,
    marginBottom: 8,
  },
  titleContainer: {
    flex: 1,
    marginRight: 8,
  },
  name: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: t.text,
  },
  company: {
    fontSize: 12,
    color: t.textMuted,
    marginTop: 2,
    fontWeight: '500' as const,
  },
  badgeContainer: {
    alignItems: 'flex-end' as const,
  },
  stageBadge: {
    backgroundColor: t.indigoBg,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
  },
  stageBadgeBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: t.indigoBg,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: t.indigoBorder,
  },
  stageText: {
    fontSize: 11,
    fontWeight: '700' as const,
    color: t.primary,
  },
  outcomeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    borderWidth: 1,
  },
  outcomeText: {
    fontSize: 10,
    fontWeight: '800' as const,
  },
  wonBadge: {
    backgroundColor: t.emeraldBg,
    borderColor: t.emeraldBorder,
  },
  wonText: {
    color: t.emerald,
  },
  lostBadge: {
    backgroundColor: t.roseBg,
    borderColor: t.roseBorder,
  },
  lostText: {
    color: t.rose,
  },
  tagsRow: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: 6,
    marginBottom: 12,
  },
  metaChip: {
    backgroundColor: t.surfaceSunken,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    maxWidth: 140,
  },
  metaChipText: {
    fontSize: 11,
    color: t.slate,
    fontWeight: '600' as const,
  },
  meetingChip: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    maxWidth: 180,
  },
  meetingActiveChip: {
    backgroundColor: t.emeraldBg,
    borderWidth: 1,
    borderColor: t.emeraldBorder,
  },
  meetingCanceledChip: {
    backgroundColor: t.roseBg,
    borderWidth: 1,
    borderColor: t.roseBorder,
  },
  meetingChipText: {
    fontSize: 10,
    fontWeight: '700' as const,
  },
  meetingActiveText: {
    color: t.emeraldText,
  },
  meetingCanceledText: {
    color: t.roseText,
  },
  outreachChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  outreachPending: {
    backgroundColor: t.surfaceSunken,
  },
  outreachOpen: {
    backgroundColor: t.amberBg,
  },
  outreachDone: {
    backgroundColor: t.emeraldBg,
  },
  outreachText: {
    fontSize: 11,
    fontWeight: '600' as const,
  },
  outreachPendingText: {
    color: t.textMuted,
  },
  outreachOpenText: {
    color: t.amber,
  },
  outreachDoneText: {
    color: t.emerald,
  },
  slaChip: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  slaWarningChip: {
    backgroundColor: t.amberBg,
    borderColor: t.amberBorder,
  },
  slaWarningText: {
    color: t.amberText,
  },
  slaCriticalChip: {
    backgroundColor: t.roseBg,
    borderColor: t.roseBorder,
  },
  slaCriticalText: {
    color: t.roseText,
  },
  slaChipText: {
    fontSize: 10,
    fontWeight: '700' as const,
  },
  actionRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    borderTopWidth: 1,
    borderTopColor: t.borderSubtle,
    paddingTop: 10,
  },
  assigneeContainer: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    flex: 1,
    marginRight: 6,
  },
  assigneeText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: t.textMuted,
  },
  unassignedText: {
    color: t.amber,
    fontWeight: '700' as const,
  },
  buttonsContainer: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
  },
  claimButton: {
    backgroundColor: t.amberSolid,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  claimButtonText: {
    color: t.onPrimary,
    fontSize: 12,
    fontWeight: '700' as const,
  },
  iconAction: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.borderSubtle,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  noPhoneText: {
    fontSize: 11,
    color: t.textMuted,
  },
});

import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Line, Polyline, Text } from 'react-native-svg';
import { useTheme } from '@/hooks/useTheme';
import { SectionHeader, EmptyState } from '@/components/ui';
import { formatCost, timelineLabel } from '@/utils/costs';
import type { CostDashboardResponse } from '@/types/api';

interface CostTimelineProps {
  timeline: CostDashboardResponse['timeline'];
}

/** Use the SVG renderer shared by the app. A single data point still has a visible marker. */
export function CostTimeline({ timeline }: CostTimelineProps) {
  const { theme: { colors, spacing } } = useTheme();
  if (!timeline.length) return <EmptyState title="No Data" description="No cost data for this period" />;

  const max = Math.max(0.01, ...timeline.map(row => row.cost));
  const x = (i: number) => timeline.length === 1 ? 199 : 68 + 262 * i / (timeline.length - 1);
  const y = (cost: number) => 145 - 125 * cost / max;
  const points = timeline.map((row, i) => x(i) + ',' + y(row.cost)).join(' ');
  const tickCount = Math.min(4, timeline.length);
  const ticks = Array.from({ length: tickCount }, (_, i) =>
    Math.round(i * (timeline.length - 1) / Math.max(1, tickCount - 1)));

  return (
    <View style={{ marginTop: 8, paddingHorizontal: spacing.sm }}>
      <SectionHeader title="Cost Timeline" />
      <Svg width="100%" height={200} viewBox="0 0 362 180" accessibilityLabel="Cost in Chinese yuan">
        {[0, max / 2, max].map(value => (
          <React.Fragment key={value}>
            <Line x1={68} y1={y(value)} x2={330} y2={y(value)} stroke={colors.surface1} />
            <Text x={61} y={y(value) + 4} fontSize={11} textAnchor="end" fill={colors.textSecondary}>
              {formatCost(value)}
            </Text>
          </React.Fragment>
        ))}
        {timeline.length > 1 && (
          <Polyline points={points} fill="none" stroke={colors.accent} strokeWidth={2.5} strokeLinejoin="round" />
        )}
        {ticks.map(i => (
          <React.Fragment key={timeline[i].date}>
            <Circle cx={x(i)} cy={y(timeline[i].cost)} r={3} fill={colors.accent} />
            <Text x={x(i)} y={165} fontSize={11} textAnchor="middle" fill={colors.textSecondary}>
              {timelineLabel(timeline[i].date)}
            </Text>
          </React.Fragment>
        ))}
      </Svg>
    </View>
  );
}

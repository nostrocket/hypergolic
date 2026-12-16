import { Fragment, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { TrendPoint } from '../runtime/diagnostic-trends';
import { elapsedLabel, trendPlot, type Metric } from './trend-plot';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

const height = 60;
type Plot = NonNullable<ReturnType<typeof trendPlot>>;

export function DiagnosticTrends({points}: {points: readonly TrendPoint[]}) {
  const {styles, isDark} = useShellStyles(createStyles);
  const span = elapsedLabel(points);
  return <View style={styles.group}>
    <MetricChart title="Shell memory" metric="appBytes" color={isDark ? '#77D9AA' : '#08704B'} points={points} span={span} />
    <MetricChart title="Shell CPU" metric="cpuPct" color={isDark ? '#87BFFF' : '#215FB4'} points={points} span={span} />
    <View style={styles.footer}>
      <Text style={styles.caption}>{points.length > 1 ? `Last ${span}` : 'Collecting samples…'}</Text>
      <Text style={styles.caption}>100% CPU = one core</Text>
    </View>
  </View>;
}

function reading(value: number | null, metric: Metric) {
  if (value === null) return 'Unavailable';
  if (metric === 'appBytes') return `${value.toFixed(1)} MB`;
  return value > 0 && value < 0.01 ? '<0.01%' : `${value.toFixed(2)}%`;
}

function MetricChart({title, metric, color, points, span}: {
  title: string; metric: Metric; color: string; points: readonly TrendPoint[]; span: string;
}) {
  const {styles} = useShellStyles(createStyles);
  const data = trendPlot(points, metric);
  const id = metric === 'appBytes' ? 'shell-trend-memory' : 'shell-trend-cpu';
  if (!data) return <View testID={id} accessible style={styles.header}>
    <Text style={styles.name}>{title}</Text>
    <Text style={styles.caption}>{points.length < 2 ? 'Collecting…' : 'Unavailable'}</Text>
  </View>;
  const current = reading(data.current, metric);
  const peak = reading(data.peak, metric);
  return <View testID={id} accessible accessibilityLabel={`${title}. Latest ${current}. Peak ${peak}. Time span ${span}.`}>
    <View style={styles.header}>
      <Text style={styles.name}>{title}</Text>
      <Text style={[styles.value, {color}]}>{current}</Text>
      <Text style={styles.caption}>Peak {peak}</Text>
    </View>
    <View style={styles.graph}>
      <View style={styles.axis}>
        <Text style={styles.tick}>{data.high}</Text>
        <Text style={styles.tick}>{data.low}</Text>
      </View>
      <Trace plot={data} color={color} />
    </View>
  </View>;
}

function Trace({plot, color}: {plot: Plot; color: string}) {
  const {styles} = useShellStyles(createStyles);
  const [width, setWidth] = useState(0);
  return <View style={styles.plot} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <View style={styles.rule} /><View style={styles.rule} /><View style={styles.rule} />
    {width > 0 && plot.vertices.map((vertex, i) => {
      const prev = plot.vertices[i - 1];
      const x = vertex.x * width, y = vertex.y * height;
      const dx = prev ? x - prev.x * width : 0;
      const dy = prev ? y - prev.y * height : 0;
      const length = Math.hypot(dx, dy);
      const endpoint = plot.vertices[i + 1]?.run !== vertex.run;
      return <Fragment key={vertex.at}>
        {prev?.run === vertex.run && <View style={[styles.line, {
          backgroundColor: color, width: length + 1, left: x - (dx + length + 1) / 2, top: y - dy / 2 - 1,
          transform: [{rotate: `${Math.atan2(dy, dx)}rad`}],
        }]} />}
        {endpoint && <View style={[styles.dot, {backgroundColor: color, left: x - 3, top: y - 3}]} />}
      </Fragment>;
    })}
  </View>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  group: {padding: 16, gap: 12, backgroundColor: c.surface, borderRadius: 16},
  header: {flexDirection: 'row', alignItems: 'baseline', columnGap: 10, rowGap: 3, flexWrap: 'wrap'},
  name: {fontFamily: f.strong, color: c.text, fontSize: 16, marginRight: 'auto'},
  value: {fontFamily: f.strong, fontSize: 16, fontVariant: ['tabular-nums']},
  caption: {fontFamily: f.body, fontSize: 13, color: c.muted},
  graph: {flexDirection: 'row', gap: 10, alignItems: 'center', marginTop: 8, marginRight: 3},
  axis: {height: height + 14, justifyContent: 'space-between', alignItems: 'flex-end', minWidth: 28},
  tick: {fontFamily: f.mono, color: c.muted, fontSize: 11},
  plot: {height, flex: 1, justifyContent: 'space-between'},
  rule: {height: StyleSheet.hairlineWidth, backgroundColor: c.border, opacity: 0.45},
  line: {position: 'absolute', height: 2, borderRadius: 1},
  dot: {position: 'absolute', width: 6, height: 6, borderRadius: 3},
  footer: {flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6},
});

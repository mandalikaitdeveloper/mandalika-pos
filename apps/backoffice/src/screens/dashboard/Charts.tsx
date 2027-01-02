import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  ReferenceLine,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import { compactRupiah, isAllZero } from '../../lib/axisFormat'
import { BRAND } from '../../lib/brand'
import {
  CHART_PRIMARY,
  CHART_GRID,
  CHART_AXIS,
  CHART_TOOLTIP,
} from '../../ui/chartColors'
import type { TrendPoint } from './metrics'


interface TrendChartProps {
  label: string
  trend: TrendPoint[]
  /** The x labels to print (see trendTicks); every bucket still draws its bar. */
  ticks: string[]
}

/** Tren Penjualan — turnover by sale date. */
export function TrendChart({ trend, ticks, label }: TrendChartProps) {
  return (
    <ResponsiveContainer width="100%" height={180}>
      <BarChart data={trend}>
        <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fontSize: 12, fontWeight: 700, fill: CHART_AXIS }}
          axisLine={false}
          tickLine={false}
          ticks={ticks}
          interval="preserveStartEnd"
          minTickGap={8}
        />
        <YAxis
          tickFormatter={compactRupiah}
          tick={{ fontSize: 12, fill: CHART_AXIS }}
          axisLine={false}
          tickLine={false}
          width="auto"
          hide={isAllZero(trend.map((p) => p.revenue))}
        />
        <Tooltip
          formatter={(v) => [BRAND.currency.format(Number(v)), label]}
          contentStyle={CHART_TOOLTIP}
          cursor={{ fill: 'var(--muted)' }}
        />
        <ReferenceLine y={0} stroke={CHART_AXIS} strokeWidth={1} />
        <Bar isAnimationActive={false} dataKey="revenue" maxBarSize={48} fill={CHART_PRIMARY} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  )
}

import { useState, useEffect, memo } from "react";
import {
  BarChart3,
  ChevronUp,
  ChevronDown,
  GripHorizontal,
} from "lucide-react";
import {
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";
import axios from "axios";
import { kelompokKategori, formatNilaiAset } from "../../lib/grafik-aset";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

const COLORS = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#84cc16",
  "#f97316",
  "#6366f1",
  "#14b8a6",
  "#e11d48",
  "#a855f7",
  "#0ea5e9",
  "#d946ef",
];

const formatRp = (v) => {
  if (v >= 1e9) {
    return `${(v / 1e9).toFixed(1)}M`;
  }
  if (v >= 1e6) {
    return `${(v / 1e6).toFixed(1)}jt`;
  }
  if (v >= 1e3) {
    return `${(v / 1e3).toFixed(0)}rb`;
  }
  return String(v);
};

const CustomTooltip = ({ active, payload, label, isValue }) => {
  if (!active || !payload?.length) {
    return null;
  }
  return (
    <div className="rounded-lg border border-border bg-white px-3 py-2 text-xs shadow-lg dark:bg-slate-900">
      <p className="mb-1 font-medium text-slate-900 dark:text-slate-100">
        {label || payload[0]?.name}
      </p>
      {payload.map((p) => (
        <p
          key={p.dataKey}
          style={{ color: p.color || p.fill }}
          className="font-semibold"
        >
          {isValue || p.dataKey === "value"
            ? `Rp ${formatNilaiAset(p.payload?.value_exact ?? p.value)}`
            : `${p.value} aset`}
        </p>
      ))}
    </div>
  );
};

// Dark-mode aware axis tick style
const useAxisTick = () => {
  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  return { fontSize: 10, fill: isDark ? "#94a3b8" : "#64748b" };
};
const useCursorStyle = () => {
  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  return { fill: isDark ? "rgba(148,163,184,0.15)" : "rgba(0,0,0,0.06)" };
};

const DarkAwareBarChart = ({
  data,
  layout,
  children,
  yWidth = 60,
  isValue,
}) => {
  const tickStyle = useAxisTick();
  const cursorStyle = useCursorStyle();
  const isVertical = layout === "vertical";
  return (
    <ResponsiveContainer width="100%" height={180}>
      <BarChart
        data={data}
        layout={layout}
        margin={{ left: isVertical ? 0 : -10, right: 8, top: 4, bottom: 4 }}
      >
        {isVertical ? (
          <>
            <XAxis
              type="number"
              tick={tickStyle}
              axisLine={false}
              tickLine={false}
              tickFormatter={isValue ? formatRp : undefined}
            />
            <YAxis
              type="category"
              dataKey="name"
              tick={tickStyle}
              width={yWidth}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => (v.length > 10 ? `${v.slice(0, 10)}..` : v)}
            />
          </>
        ) : (
          <>
            <XAxis
              dataKey="name"
              tick={tickStyle}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => (v.length > 8 ? `${v.slice(0, 8)}..` : v)}
            />
            <YAxis
              tick={tickStyle}
              axisLine={false}
              tickLine={false}
              tickFormatter={isValue ? formatRp : undefined}
            />
          </>
        )}
        <Tooltip
          content={<CustomTooltip isValue={isValue} />}
          cursor={cursorStyle}
        />
        {children}
      </BarChart>
    </ResponsiveContainer>
  );
};

const PieLabel = ({ cx, cy, midAngle, innerRadius, outerRadius, percent }) => {
  if (percent < 0.05) {
    return null;
  }
  const RADIAN = Math.PI / 180;
  const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
  const x = cx + radius * Math.cos(-midAngle * RADIAN);
  const y = cy + radius * Math.sin(-midAngle * RADIAN);
  return (
    <text
      x={x}
      y={y}
      fill="white"
      textAnchor="middle"
      dominantBaseline="central"
      className="text-xs font-bold"
    >
      {`${(percent * 100).toFixed(0)}%`}
    </text>
  );
};

const ChartCard = memo(({ title, children }) => (
  <div className="min-w-0 rounded-lg border border-border bg-card p-3">
    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
      {title}
    </h3>
    {children}
  </div>
));
ChartCard.displayName = "ChartCard";

const labelKategori = (nama) => (
  <span className="text-xs text-muted-foreground">
    {nama.length > 13 ? `${nama.slice(0, 13)}…` : nama}
  </span>
);

const IsiGrafik = ({ hasil, hasData }) => {
  if (!hasil) {
    return (
      <div
        role="status"
        className="py-8 text-center text-xs text-muted-foreground"
      >
        Memuat grafik…
      </div>
    );
  }
  if (hasil.gagal) {
    return (
      <div
        role="alert"
        className="py-6 text-center text-xs text-muted-foreground"
      >
        Grafik gagal dimuat. Buka kembali panel untuk mencoba lagi.
      </div>
    );
  }
  if (!hasData) {
    return (
      <div className="py-6 text-center text-xs text-muted-foreground">
        Tidak ada data untuk ditampilkan
      </div>
    );
  }
  const { data } = hasil;
  const { utama: kategori, distribusi } = kelompokKategori(
    data.by_category,
    data.total_assets
  );
  return (
    <div className="grid grid-cols-1 gap-2 p-1 md:grid-cols-2 lg:grid-cols-3">
      {/* 1. Distribusi per Kategori - Donut */}
      {kategori.length > 0 && (
        <ChartCard title="Distribusi per Kategori">
          <ResponsiveContainer width="100%" height={180}>
            <PieChart>
              <Pie
                data={distribusi}
                cx="50%"
                cy="50%"
                innerRadius={35}
                outerRadius={70}
                dataKey="count"
                nameKey="name"
                labelLine={false}
                label={PieLabel}
                stroke="none"
              >
                {distribusi.map((item, i) => (
                  <Cell key={item.name} fill={COLORS[i % COLORS.length]} />
                ))}
              </Pie>
              <Tooltip content={<CustomTooltip />} />
              <Legend
                layout="vertical"
                align="right"
                verticalAlign="middle"
                iconSize={8}
                iconType="circle"
                formatter={labelKategori}
              />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>
      )}

      {/* 2. Distribusi per Kondisi - Bar */}
      {data.by_condition?.length > 0 && (
        <ChartCard title="Distribusi per Kondisi">
          <DarkAwareBarChart data={data.by_condition} layout="vertical">
            <Bar dataKey="count" radius={[0, 4, 4, 0]}>
              {data.by_condition.map((item, i) => (
                <Cell key={item.name} fill={COLORS[i % COLORS.length]} />
              ))}
            </Bar>
          </DarkAwareBarChart>
        </ChartCard>
      )}

      {/* 3. Distribusi per Status - Bar */}
      {data.by_status?.length > 0 && (
        <ChartCard title="Distribusi per Status">
          <DarkAwareBarChart data={data.by_status} layout="vertical">
            <Bar dataKey="count" radius={[0, 4, 4, 0]}>
              {data.by_status.map((item, i) => (
                <Cell key={item.name} fill={COLORS[(i + 3) % COLORS.length]} />
              ))}
            </Bar>
          </DarkAwareBarChart>
        </ChartCard>
      )}

      {/* 4. Top 10 Lokasi - Horizontal Bar */}
      {data.by_location?.length > 0 && (
        <ChartCard title="Top 10 Lokasi">
          <DarkAwareBarChart
            data={data.by_location}
            layout="vertical"
            yWidth={90}
          >
            <Bar dataKey="count" fill="#3b82f6" radius={[0, 4, 4, 0]} />
          </DarkAwareBarChart>
        </ChartCard>
      )}

      {/* 5. Nilai Aset per Kategori - Bar */}
      {kategori.length > 0 && (
        <ChartCard title="Nilai per kategori teratas (Rp)">
          <DarkAwareBarChart data={kategori} layout="horizontal" isValue>
            <Bar dataKey="value" fill="#10b981" radius={[4, 4, 0, 0]}>
              {kategori.map((item, i) => (
                <Cell key={item.name} fill={COLORS[(i + 5) % COLORS.length]} />
              ))}
            </Bar>
          </DarkAwareBarChart>
        </ChartCard>
      )}
    </div>
  );
};

const AnalyticsPanel = memo(
  ({
    activityId,
    isOpen,
    onToggle,
    panelHeight,
    onDragStart,
    embedded = false,
  }) => {
    const [hasil, setHasil] = useState(null);
    const terkini = hasil?.activityId === activityId ? hasil : null;
    const data = terkini?.data;

    useEffect(() => {
      if (!isOpen) {
        return;
      }
      const controller = new AbortController();
      const fetchAnalytics = async () => {
        try {
          const params = new URLSearchParams();
          if (activityId) {
            params.append("activity_id", activityId);
          }
          const response = await axios.get(
            `${API}/assets/analytics?${params}`,
            {
              signal: controller.signal,
            }
          );
          if (!controller.signal.aborted) {
            setHasil({ activityId, data: response.data });
          }
        } catch {
          if (!controller.signal.aborted) {
            setHasil({ activityId, gagal: true });
          }
        }
      };
      void fetchAnalytics();
      return () => controller.abort();
    }, [activityId, isOpen]);

    const hasData =
      data &&
      (data.by_category?.length > 0 ||
        data.by_condition?.length > 0 ||
        data.by_status?.length > 0);

    const chartsContent = <IsiGrafik hasil={terkini} hasData={hasData} />;

    // Mode embedded: header sudah jadi segmen di kontrol gabungan; render isi +
    // pegangan geser tinggi di bagian bawah kartu.
    if (embedded) {
      if (!isOpen) {
        return null;
      }
      return (
        <div
          className="mt-1.5 select-none overflow-hidden rounded-xl border border-border bg-card shadow-sm print:hidden"
          data-testid="analytics-panel-wrapper"
        >
          <div
            className="overflow-y-auto overflow-x-hidden"
            style={{ height: panelHeight }}
            data-testid="analytics-content"
          >
            {chartsContent}
          </div>
          <div
            className="flex cursor-ns-resize touch-none items-center justify-center border-t border-border py-1 hover:bg-muted"
            onMouseDown={onDragStart}
            onTouchStart={onDragStart}
            data-testid="analytics-drag-handle"
          >
            <GripHorizontal className="h-4 w-4 text-muted-foreground" />
          </div>
        </div>
      );
    }

    return (
      <div
        className="select-none print:hidden"
        data-testid="analytics-panel-wrapper"
      >
        <div className="flex items-center rounded-xl border border-border bg-card shadow-sm">
          <button
            type="button"
            className="flex flex-1 items-center gap-2 px-3 py-1.5 hover:bg-muted"
            onClick={onToggle}
            aria-expanded={isOpen}
            data-testid="analytics-toggle"
          >
            <BarChart3 className="h-4 w-4 text-blue-600" />
            <span className="mr-auto text-xs font-semibold text-foreground">
              Dashboard Analytics
            </span>
            {isOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
          {!!isOpen && (
            <span
              className="cursor-grab touch-none p-1"
              onMouseDown={onDragStart}
              onTouchStart={onDragStart}
              data-testid="analytics-drag-handle"
            >
              <GripHorizontal className="h-4 w-4 text-muted-foreground" />
            </span>
          )}
        </div>
        {/* Expandable content */}
        {!!isOpen && (
          <div
            className="mt-1 overflow-y-auto overflow-x-hidden"
            style={{ height: panelHeight }}
            data-testid="analytics-content"
          >
            {chartsContent}
          </div>
        )}
      </div>
    );
  }
);

AnalyticsPanel.displayName = "AnalyticsPanel";

export default AnalyticsPanel;

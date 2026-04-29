import { useEffect, useState } from "react";
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, LineChart, Line, CartesianGrid } from "recharts";
import { MessageSquare, Headphones, Clock, Sparkles } from "lucide-react";
import { api } from "../lib/client";
import { formatDuration } from "../lib/format";

type Stats = {
  chats: number;
  messages: number;
  audios: number;
  totalDurationSec: number;
  sentimentCounts: Record<string, number>;
  topKeywords: Array<{ keyword: string; count: number }>;
  topSpeakers: Array<{ id: string; talkTimeSec: number }>;
  activityByDay: Record<string, number>;
};

const SENT_COLORS: Record<string, string> = {
  positive: "#10b981",
  neutral: "#94a3b8",
  negative: "#f43f5e",
};

export default function DashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    api.get<Stats>("/stats").then(({ data }) => setStats(data));
  }, []);

  if (!stats) return <div className="p-8 text-ink-400">Загрузка статистики…</div>;

  const chartTextColor = "var(--text)";
  const chartMutedColor = "var(--muted)";
  const chartGridColor = "rgba(96, 114, 163, 0.22)";
  const sentimentData = Object.entries(stats.sentimentCounts).map(([name, value]) => ({ name, value }));
  const activityData = Object.entries(stats.activityByDay)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date: date.slice(5), value }));
  const keywordsData = stats.topKeywords.slice(0, 10);

  return (
    <div className="flex-1 overflow-y-auto p-8">
      <div className="max-w-6xl mx-auto">
        <h1 className="text-3xl font-bold mb-1 gradient-text">Дашборд</h1>
        <p className="text-ink-400 mb-8">Статистика по твоим аудио и чатам</p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          <Stat icon={<MessageSquare className="w-5 h-5" />} label="Чатов" value={stats.chats} />
          <Stat icon={<Headphones className="w-5 h-5" />} label="Аудиозаписей" value={stats.audios} />
          <Stat icon={<Clock className="w-5 h-5" />} label="Всего аудио" value={formatDuration(stats.totalDurationSec)} />
          <Stat icon={<Sparkles className="w-5 h-5" />} label="Сообщений" value={stats.messages} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
          <Card title="Тональность аудио">
            {sentimentData.some((d) => d.value > 0) ? (
              <ResponsiveContainer width="100%" height={240}>
                <PieChart>
                  <Pie
                    data={sentimentData}
                    dataKey="value"
                    nameKey="name"
                    outerRadius={90}
                    label={{ fill: chartTextColor, fontSize: 14 }}
                  >
                    {sentimentData.map((d) => (
                      <Cell key={d.name} fill={SENT_COLORS[d.name] ?? "#94a3b8"} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: chartTextColor }} itemStyle={{ color: chartTextColor }} />
                </PieChart>
              </ResponsiveContainer>
            ) : <Empty />}
          </Card>

          <Card title="Активность за 14 дней">
            {activityData.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={activityData}>
                  <CartesianGrid stroke={chartGridColor} strokeDasharray="3 3" />
                  <XAxis dataKey="date" stroke={chartMutedColor} fontSize={12} tick={{ fill: chartTextColor }} />
                  <YAxis stroke={chartMutedColor} fontSize={12} allowDecimals={false} tick={{ fill: chartTextColor }} />
                  <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: chartTextColor }} itemStyle={{ color: chartTextColor }} />
                  <Line type="monotone" dataKey="value" stroke="#7c5cff" strokeWidth={2} dot={{ fill: "#7c5cff" }} />
                </LineChart>
              </ResponsiveContainer>
            ) : <Empty />}
          </Card>
        </div>

        <Card title="Топ ключевых слов">
          {keywordsData.length ? (
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={keywordsData}>
                <CartesianGrid stroke={chartGridColor} strokeDasharray="3 3" />
                <XAxis dataKey="keyword" stroke={chartMutedColor} fontSize={12} angle={-20} textAnchor="end" height={70} tick={{ fill: chartTextColor }} />
                <YAxis stroke={chartMutedColor} fontSize={12} allowDecimals={false} tick={{ fill: chartTextColor }} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: chartTextColor }} itemStyle={{ color: chartTextColor }} />
                <Bar dataKey="count" fill="#7c5cff" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : <Empty />}
        </Card>
      </div>
    </div>
  );
}

const tooltipStyle = {
  background: "var(--panel)",
  color: "var(--text)",
  border: "1px solid rgba(96, 114, 163, 0.28)",
  borderRadius: 8,
  fontSize: 12,
};

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: React.ReactNode }) {
  return (
    <div className="glass rounded-2xl p-5">
      <div className="flex items-center gap-2 text-ink-400 text-sm mb-2">
        <span className="text-accent-light">{icon}</span>
        {label}
      </div>
      <div className="text-2xl font-bold">{value}</div>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="glass rounded-2xl p-5">
      <h3 className="font-semibold mb-3">{title}</h3>
      {children}
    </div>
  );
}

function Empty() {
  return <div className="text-ink-400 text-sm py-8 text-center">Данных пока нет</div>;
}

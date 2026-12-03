import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, or, query, where } from 'firebase/firestore';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { Camera, ShieldCheck, Clock3, Activity, Eye, Download, FileSpreadsheet, X, MonitorCheck, Video, StopCircle } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../contexts/AuthContext';
import { apiRequest } from '../../services/hrmsApi';
import { exportToCsv, exportToXlsx } from '../../utils/exportUtils';
import { getChartTheme, useThemeMode } from '../../utils/themeUtils';
import { isMonitoringAgentOnline, type MonitoringAgentStatusLike } from '../../utils/monitoringUtils';

type Snapshot = {
  id: string;
  uid: string;
  employeeName: string;
  departmentId: string;
  date: string;
  capturedAt: string;
  activeApp: string;
  windowTitle: string;
  idleSeconds: number;
  activityPercent: number;
};

type AgentStatus = MonitoringAgentStatusLike;

export const MonitoringModule: React.FC = () => {
  const { effectiveRole, employeeProfile, roleAssignment, firebaseUser } = useAuth();
  const { isLight } = useThemeMode();
  const chartTheme = getChartTheme(isLight);

  const role = effectiveRole || 'employee';
  const deptId = employeeProfile?.departmentId || roleAssignment?.departmentId || '';
  const canView = ['super_admin', 'hr_manager', 'dept_manager', 'team_lead'].includes(role);
  const isDeptManager = role === 'dept_manager';
  const isTeamLead = role === 'team_lead';
  const isDeptScoped = isDeptManager || isTeamLead;
  const actorUid = firebaseUser?.uid || roleAssignment?.uid || '';

  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [agentStatuses, setAgentStatuses] = useState<AgentStatus[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [opening, setOpening] = useState<string | null>(null);

  // Inline signed-URL screenshot viewer modal (avoids window.open popup/iframe blocks)
  const [viewerSnapshot, setViewerSnapshot] = useState<Snapshot | null>(null);
  const [viewerUrl, setViewerUrl] = useState<string>('');
  const [expandedEmployees, setExpandedEmployees] = useState<Set<string>>(new Set());
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());
  const [livePreview, setLivePreview] = useState<{ uid: string; employeeName: string; image: string; capturedAt: string; error: string } | null>(null);
  const [startingLiveView, setStartingLiveView] = useState<string | null>(null);
  const recordingCanvasRef = useRef<HTMLCanvasElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) {
      setLoading(false);
      return;
    }

    const snapQ = isTeamLead
      ? query(collection(db, 'monitoringSnapshots'), or(
          where('teamLeadUid', '==', actorUid),
          where('reportingManagerUid', '==', actorUid),
        ))
      : isDeptManager && deptId
        ? query(collection(db, 'monitoringSnapshots'), where('departmentId', '==', deptId))
        : collection(db, 'monitoringSnapshots');

    const statusQ = isTeamLead
      ? query(collection(db, 'monitoringAgentStatus'), or(
          where('teamLeadUid', '==', actorUid),
          where('reportingManagerUid', '==', actorUid),
        ))
      : isDeptManager && deptId
        ? query(collection(db, 'monitoringAgentStatus'), where('departmentId', '==', deptId))
        : collection(db, 'monitoringAgentStatus');

    const unsubSnaps = onSnapshot(
      snapQ,
      (snap) => {
        setSnapshots(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as Snapshot))
            .sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || ''))
        );
        setLoading(false);
        setError('');
      },
      (err) => {
        setError(err.message);
        setLoading(false);
      }
    );

    const unsubStatus = onSnapshot(
      statusQ,
      (snap) => {
        setAgentStatuses(snap.docs.map((d) => ({ uid: d.id, ...d.data() } as AgentStatus)));
      },
      () => {
        // Ignore optional heartbeat listener issues if collection is empty
      }
    );

    return () => {
      unsubSnaps();
      unsubStatus();
    };
  }, [canView, isDeptScoped, isDeptManager, isTeamLead, deptId, actorUid]);


  useEffect(() => {
    if (!livePreview?.image || !recordingCanvasRef.current || !isRecording) return;
    const canvas = recordingCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const frame = new Image();
    frame.onload = () => {
      canvas.width = frame.naturalWidth || frame.width;
      canvas.height = frame.naturalHeight || frame.height;
      ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
    };
    frame.src = livePreview.image;
  }, [livePreview?.image, isRecording]);

  const startRecording = () => {
    const canvas = recordingCanvasRef.current;
    if (!canvas || !('MediaRecorder' in window)) {
      setError('Screen recording is not supported in this browser.');
      return;
    }
    setRecordingUrl((url) => { if (url) URL.revokeObjectURL(url); return null; });
    recordingChunksRef.current = [];
    const stream = canvas.captureStream(1);
    const recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm' });
    recorder.ondataavailable = (event) => { if (event.data.size) recordingChunksRef.current.push(event.data); };
    recorder.onstop = () => {
      const blob = new Blob(recordingChunksRef.current, { type: 'video/webm' });
      setRecordingUrl(URL.createObjectURL(blob));
      stream.getTracks().forEach((track) => track.stop());
      setIsRecording(false);
    };
    recorder.start(1000);
    recorderRef.current = recorder;
    setIsRecording(true);
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop();
  };

  useEffect(() => {
    if (!livePreview?.uid) return;
    let cancelled = false;
    let busy = false;
    const loadFrame = async () => {
      if (busy || cancelled) return;
      busy = true;
      try {
        const frame = await apiRequest<{ image: string; capturedAt: string; employeeName: string }>('/api/monitoring/live-view/frame?uid=' + encodeURIComponent(livePreview.uid));
        if (!cancelled) setLivePreview((current) => current ? { ...current, image: frame.image, capturedAt: frame.capturedAt, employeeName: frame.employeeName, error: '' } : null);
      } catch (err) {
        if (!cancelled) setLivePreview((current) => current ? { ...current, error: err instanceof Error ? err.message : 'Waiting for live frame…' } : null);
      } finally {
        busy = false;
      }
    };
    void loadFrame();
    const timer = window.setInterval(() => void loadFrame(), 2200);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [livePreview?.uid]);

  const startLiveView = async (agent: AgentStatus) => {
    setStartingLiveView(agent.uid);
    setError('');
    try {
      await apiRequest('/api/monitoring/live-view/start', { method: 'POST', body: JSON.stringify({ uid: agent.uid }) });
      setLivePreview({ uid: agent.uid, employeeName: agent.employeeName || 'Employee', image: '', capturedAt: '', error: 'Waiting for the desktop agent to send its first frame…' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start live preview.');
    } finally {
      setStartingLiveView(null);
    }
  };

  const stopLiveView = async () => {
    if (!livePreview) return;
    const uid = livePreview.uid;
    try {
      await apiRequest('/api/monitoring/live-view/stop', { method: 'POST', body: JSON.stringify({ uid }) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to stop live preview.');
    } finally {
      setLivePreview(null);
    }
  };

  const openSnapshot = async (row: Snapshot) => {
    setOpening(row.id);
    setError('');
    try {
      const result = await apiRequest<{ url: string }>('/api/monitoring/snapshot-url', {
        method: 'POST',
        body: JSON.stringify({ snapshotId: row.id }),
      });
      setViewerSnapshot(row);
      setViewerUrl(result.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load signed screenshot.');
    } finally {
      setOpening(null);
    }
  };

  const visible = useMemo(() => {
    return snapshots.filter((s) => {
      const matchesDate = !dateFilter || s.date === dateFilter;
      const matchesText =
        !filter ||
        `${s.employeeName} ${s.activeApp} ${s.windowTitle} ${s.date}`
          .toLowerCase()
          .includes(filter.toLowerCase());
      return matchesDate && matchesText;
    });
  }, [snapshots, filter, dateFilter]);

  const employeeFolders = useMemo(() => {
    const employees = new Map<string, { uid: string; employeeName: string; dates: Map<string, Snapshot[]> }>();
    visible.forEach((snapshot) => {
      const uid = snapshot.uid || 'unknown';
      if (!employees.has(uid)) {
        employees.set(uid, { uid, employeeName: snapshot.employeeName || 'Employee name unavailable', dates: new Map() });
      }
      const employee = employees.get(uid)!;
      const date = snapshot.date || (snapshot.capturedAt ? snapshot.capturedAt.slice(0, 10) : 'Unknown date');
      if (!employee.dates.has(date)) employee.dates.set(date, []);
      employee.dates.get(date)!.push(snapshot);
    });
    return [...employees.values()]
      .sort((a, b) => a.employeeName.localeCompare(b.employeeName))
      .map((employee) => ({
        ...employee,
        dates: [...employee.dates.entries()]
          .sort((a, b) => b[0].localeCompare(a[0]))
          .map(([date, rows]) => ({ date, rows: rows.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt)) })),
      }));
  }, [visible]);

  const analytics = useMemo(() => {
    const apps = new Map<string, number>();
    const chronological = [...visible].sort((a, b) => a.uid.localeCompare(b.uid) || new Date(a.capturedAt).getTime() - new Date(b.capturedAt).getTime());
    chronological.forEach((sample, index) => {
      const next = chronological[index + 1];
      if (!next || next.uid !== sample.uid || (next.activeApp || 'Unknown') !== (sample.activeApp || 'Unknown')) return;
      const gapSeconds = Math.floor((new Date(next.capturedAt).getTime() - new Date(sample.capturedAt).getTime()) / 1000);
      // Estimate continuity only when two consecutive samples show the same app; never extrapolate across long gaps.
      if (gapSeconds > 0 && gapSeconds <= 15 * 60) {
        const app = sample.activeApp || 'Unknown';
        apps.set(app, (apps.get(app) || 0) + gapSeconds);
      }
    });
    const byDate = new Map<string, { count: number; activitySum: number; idleSeconds: number }>();
    visible.forEach((s) => {
      const day = s.date || (s.capturedAt ? s.capturedAt.slice(0, 10) : 'Unknown');
      const prev = byDate.get(day) || { count: 0, activitySum: 0, idleSeconds: 0 };
      byDate.set(day, {
        count: prev.count + 1,
        activitySum: prev.activitySum + (Number(s.activityPercent) || 0),
        idleSeconds: prev.idleSeconds + (Number(s.idleSeconds) || 0),
      });
    });

    const topApps = [...apps.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const avgActivity = visible.length
      ? Math.round(visible.reduce((sum, s) => sum + (Number(s.activityPercent) || 0), 0) / visible.length)
      : 0;
    const totalIdleSeconds = visible.reduce((sum, s) => sum + (Number(s.idleSeconds) || 0), 0);

    const trend = [...byDate.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([date, stats]) => ({
        date: date.slice(5),
        activity: Math.round(stats.activitySum / stats.count),
        idleMinutes: Math.round(stats.idleSeconds / 60),
        samples: stats.count,
      }));

    return { topApps, avgActivity, totalIdleSeconds, trend };
  }, [visible]);

  const exportRows = () =>
    visible.map((s) => [
      s.date,
      new Date(s.capturedAt).toLocaleString(),
      s.employeeName,
      s.activeApp || 'Unknown',
      s.windowTitle || '',
      `${s.activityPercent}%`,
      Math.floor((s.idleSeconds || 0) / 60),
    ]);

  const exportHeaders = ['Date', 'Captured At', 'Employee', 'Active App', 'Window Title', 'Activity %', 'Idle (min)'];

  if (!canView) {
    return (
      <div className="rounded-2xl border border-[#343A46] bg-[#151922] p-6 text-sm text-[#A1A1AA]">
        Only Team Leads, Managers, HR, and Super Admin can view monitoring records.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-[#FF8B5B] font-semibold">Workplace monitoring</p>
          <h1 className="font-display text-2xl font-bold text-[#FFFFFF] mt-1">Screen Monitoring</h1>
          <p className="text-sm text-[#A1A1AA] mt-1">
            Screenshots are captured at random intervals during checked-in working hours only. Monitoring pauses during recorded breaks.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={visible.length === 0}
            onClick={() => exportToCsv('ace_monitoring_snapshots', exportHeaders, exportRows())}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#151922] border border-[#292D36] text-[#FFFFFF] hover:border-[#FF4634]/40 text-xs rounded-xl disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[#FF6A33]" />
            Export CSV
          </button>
          <button
            type="button"
            disabled={visible.length === 0}
            onClick={() => void exportToXlsx('ace_monitoring_snapshots', exportHeaders, exportRows(), 'Monitoring')}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#151922] border border-[#292D36] text-[#FFFFFF] hover:border-[#FF4634]/40 text-xs rounded-xl disabled:opacity-50"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
            Export XLSX
          </button>
        </div>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-[#343A46] bg-[#151922] p-4">
          <Camera className="text-[#FF8B5B]" size={18} />
          <div className="text-xs text-[#A1A1AA] mt-2">Stored screenshots</div>
          <div className="text-xl font-semibold text-[#FFFFFF]">{visible.length}</div>
        </div>
        <div className="rounded-xl border border-[#343A46] bg-[#151922] p-4">
          <MonitorCheck className="text-emerald-400" size={18} />
          <div className="text-xs text-[#A1A1AA] mt-2">Online desktop agents</div>
          <div className="text-xl font-semibold text-[#FFFFFF]">
            {agentStatuses.filter((a) => isMonitoringAgentOnline(a)).length} / {agentStatuses.length}
          </div>
        </div>
        <div className="rounded-xl border border-[#343A46] bg-[#151922] p-4">
          <ShieldCheck className="text-[#FF8B5B]" size={18} />
          <div className="text-xs text-[#A1A1AA] mt-2">Permitted access</div>
          <div className="text-sm font-semibold text-[#FFFFFF] mt-1">
            {isDeptScoped ? 'Department Team Scope' : 'Team Lead / Manager / HR / Admin'}
          </div>
        </div>
        <div className="rounded-xl border border-[#343A46] bg-[#151922] p-4">
          <Clock3 className="text-[#FF8B5B]" size={18} />
          <div className="text-xs text-[#A1A1AA] mt-2">Retention policy</div>
          <div className="text-sm font-semibold text-[#FFFFFF] mt-1">30–90 days auto-purge</div>
        </div>
      </div>

      <section className="rounded-2xl border border-[#343A46] bg-[#151922] p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-[#FFFFFF]">Connected Employees</h2>
            <p className="text-xs text-[#A1A1AA] mt-1">Live agent heartbeat and most recent screenshot for each employee who has connected the agent.</p>
          </div>
          <span className="text-xs text-[#A1A1AA]">{agentStatuses.length} registered agent(s)</span>
        </div>
        {agentStatuses.length ? (
          <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-2">
            {[...agentStatuses].sort((a,b) => (a.employeeName || a.uid).localeCompare(b.employeeName || b.uid)).map((agent) => {
              const online = isMonitoringAgentOnline(agent);
              return (
                <article key={agent.uid} className="rounded-xl border border-[#292D36] bg-[#0B0D12] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-[#FFFFFF] truncate">{agent.employeeName || 'Employee name unavailable'}</div>
                      <div className="text-[10px] text-[#A1A1AA] truncate">{agent.uid}</div>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ${online ? 'bg-emerald-500/10 text-emerald-400' : 'bg-zinc-500/10 text-zinc-400'}`}>
                      {online ? 'ONLINE' : 'OFFLINE'}
                    </span>
                  </div>
                  <div className="mt-3 space-y-1 text-[11px] text-[#A1A1AA]">
                    <div>Last seen: <span className="text-[#D4D4D8]">{agent.lastHeartbeat || agent.lastHeartbeatAt ? new Date(agent.lastHeartbeat || agent.lastHeartbeatAt || '').toLocaleString() : 'Not yet reported'}</span></div>
                    <div>Last screenshot: <span className="text-[#D4D4D8]">{agent.lastScreenshotAt ? new Date(agent.lastScreenshotAt).toLocaleString() : 'No screenshot uploaded yet'}</span></div>
                    <div>Agent state: <span className="text-[#D4D4D8]">{agent.state || 'Unknown'}</span></div>
                    <button
                      type="button"
                      disabled={!online || startingLiveView === agent.uid || Boolean(livePreview)}
                      onClick={() => void startLiveView(agent)}
                      className="mt-2 w-full rounded-lg px-3 py-2 text-xs font-semibold bg-[#FF4634] text-white disabled:opacity-40"
                    >
                      {startingLiveView === agent.uid ? 'Starting…' : 'Live View'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <p className="rounded-xl bg-[#0B0D12] p-4 text-sm text-[#A1A1AA]">No employee agent has sent a heartbeat yet. Sign in to the desktop agent with the employee's verified HRMS account and start it during a checked-in shift.</p>
        )}
      </section>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter by employee, app, window title…"
          className="sm:col-span-3 w-full rounded-xl bg-[#151922] border border-[#343A46] p-3 text-sm text-[#FFFFFF] focus:border-[#FF4634] focus:outline-none"
        />
        <input
          type="date"
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value)}
          className="w-full rounded-xl bg-[#151922] border border-[#343A46] p-3 text-sm text-[#FFFFFF] font-mono focus:border-[#FF4634] focus:outline-none"
        />
      </div>

      {/* Sampled Productivity Trend & App Summary */}
      <section className="rounded-2xl border border-[#343A46] bg-[#151922] p-5 space-y-4">
        <div>
          <h2 className="font-semibold text-[#FFFFFF] flex items-center gap-2">
            <Activity size={17} className="text-[#FF6A33]" /> Sampled Productivity Trend & App Summary
          </h2>
          <p className="text-xs text-[#A1A1AA] mt-1">
            App time is an estimate only where consecutive samples show the same app (maximum 15-minute gap); this is not continuous recording or a standalone performance score.
          </p>
        </div>

        <div className="grid md:grid-cols-3 gap-4">
          <div className="rounded-xl bg-[#0B0D12] border border-[#292D36] p-3.5">
            <div className="text-xs text-[#A1A1AA]">Average sampled activity</div>
            <div className="text-2xl font-bold text-[#FFFFFF] mt-1">{analytics.avgActivity}%</div>
          </div>
          <div className="rounded-xl bg-[#0B0D12] border border-[#292D36] p-3.5">
            <div className="text-xs text-[#A1A1AA]">Sampled idle time</div>
            <div className="text-2xl font-bold text-[#FFFFFF] mt-1">{Math.floor(analytics.totalIdleSeconds / 60)}m</div>
          </div>
          <div className="rounded-xl bg-[#0B0D12] border border-[#292D36] p-3.5">
            <div className="text-xs text-[#A1A1AA] mb-1">Top active apps</div>
            {analytics.topApps.length ? (
              analytics.topApps.map(([app, seconds]) => (
                <div key={app} className="flex justify-between text-xs mt-1 text-[#D4D4D8]">
                  <span className="truncate">{app}</span>
                  <b className="text-[#FFFFFF]">{Math.round(seconds / 60)}m est.</b>
                </div>
              ))
            ) : (
              <div className="text-xs text-[#A1A1AA]">No samples yet</div>
            )}
          </div>
        </div>

        {analytics.trend.length > 0 && (
          <div className="h-52 w-full pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={analytics.trend}>
                <defs>
                  <linearGradient id="aceActivityGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#FF4634" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#FF4634" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={chartTheme.gridStroke} />
                <XAxis dataKey="date" stroke={chartTheme.axisStroke} tick={{ fill: chartTheme.tickFill, fontSize: 11 }} />
                <YAxis stroke={chartTheme.axisStroke} tick={{ fill: chartTheme.tickFill, fontSize: 11 }} domain={[0, 100]} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: chartTheme.tooltipBg,
                    borderColor: chartTheme.tooltipBorder,
                    borderRadius: '10px',
                    color: chartTheme.tooltipText,
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="activity"
                  name="Avg Activity %"
                  stroke="#FF4634"
                  strokeWidth={2}
                  fill="url(#aceActivityGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {error && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-400">
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-[#A1A1AA]">Loading monitoring records…</p>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border border-[#343A46] bg-[#151922] p-6 text-sm text-[#A1A1AA]">
          No screenshots match your current filters or team scope.
        </div>
      ) : (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-[#FFFFFF]">Employee screenshot folders</h2>
            <span className="text-xs text-[#A1A1AA]">{employeeFolders.length} employee folder(s)</span>
          </div>
          {employeeFolders.map((employee) => {
            const employeeOpen = expandedEmployees.has(employee.uid);
            const screenshotCount = employee.dates.reduce((sum, day) => sum + day.rows.length, 0);
            return (
              <article key={employee.uid} className="rounded-xl border border-[#343A46] bg-[#151922] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedEmployees((current) => {
                    const next = new Set(current);
                    if (next.has(employee.uid)) next.delete(employee.uid); else next.add(employee.uid);
                    return next;
                  })}
                  className="w-full flex items-center justify-between gap-3 p-4 text-left hover:bg-[#1B1F28]"
                  aria-expanded={employeeOpen}
                >
                  <span className="min-w-0">
                    <span className="block font-semibold text-sm text-white">{employee.employeeName}</span>
                    <span className="block text-[11px] text-[#A1A1AA]">{employee.uid}</span>
                  </span>
                  <span className="flex items-center gap-3 shrink-0 text-xs text-[#A1A1AA]">
                    {employee.dates.length} date(s) · {screenshotCount} screenshot(s)
                    <span>{employeeOpen ? '−' : '+'}</span>
                  </span>
                </button>
                {employeeOpen && (
                  <div className="border-t border-[#292D36] p-3 space-y-3">
                    {employee.dates.map((day) => {
                      const dateKey = employee.uid + ':' + day.date;
                      const dateOpen = expandedDates.has(dateKey);
                      return (
                        <section key={dateKey} className="rounded-lg border border-[#292D36] bg-[#0B0D12] overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setExpandedDates((current) => {
                              const next = new Set(current);
                              if (next.has(dateKey)) next.delete(dateKey); else next.add(dateKey);
                              return next;
                            })}
                            className="w-full flex items-center justify-between p-3 text-left"
                            aria-expanded={dateOpen}
                          >
                            <span className="text-sm font-medium text-[#FFFFFF]">{day.date}</span>
                            <span className="text-xs text-[#A1A1AA]">{day.rows.length} screenshot(s) {dateOpen ? '−' : '+'}</span>
                          </button>
                          {dateOpen && (
                            <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3 p-3 border-t border-[#292D36]">
                              {day.rows.map((row) => (
                                <article key={row.id} className="rounded-xl border border-[#343A46] bg-[#151922] p-3 flex flex-col justify-between">
                                  <div>
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="font-semibold text-sm text-white">{row.activeApp || 'Unknown app'}</div>
                                      <span className="text-[10px] text-[#A1A1AA]">{new Date(row.capturedAt).toLocaleTimeString()}</span>
                                    </div>
                                    <p className="text-xs text-[#A1A1AA] mt-1 line-clamp-2">{row.windowTitle || 'No window title captured'}</p>
                                    <div className="grid grid-cols-2 gap-2 mt-3">
                                      <div className="rounded-lg bg-[#0B0D12] border border-[#292D36] p-2">
                                        <div className="text-[10px] text-[#A1A1AA]">Activity</div>
                                        <div className="text-sm font-semibold text-white">{row.activityPercent}%</div>
                                      </div>
                                      <div className="rounded-lg bg-[#0B0D12] border border-[#292D36] p-2">
                                        <div className="text-[10px] text-[#A1A1AA]">Idle</div>
                                        <div className="text-sm font-semibold text-white">{Math.floor((row.idleSeconds || 0) / 60)}m</div>
                                      </div>
                                    </div>
                                  </div>
                                  <div className="flex items-center justify-end mt-3 pt-2 border-t border-[#292D36]">
                                    <button
                                      type="button"
                                      disabled={opening === row.id}
                                      onClick={() => void openSnapshot(row)}
                                      className="ace-btn-primary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                                    >
                                      <Eye size={12} />
                                      {opening === row.id ? 'Loading…' : 'View screenshot'}
                                    </button>
                                  </div>
                                </article>
                              ))}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}


      {livePreview && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/85 backdrop-blur-sm" />
          <section className="relative z-10 w-full max-w-6xl rounded-2xl border border-[#343A46] bg-[#151922] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-white">Live Preview · {livePreview.employeeName}</h3>
                <p className="text-xs text-[#A1A1AA]">On-demand screen preview · refreshes approximately every 2–3 seconds · working hours only</p>
              </div>
              <button type="button" onClick={() => void stopLiveView()} className="rounded-lg bg-[#292D36] px-3 py-2 text-xs text-white">Stop viewing</button>
            </div>
            <canvas ref={recordingCanvasRef} className="hidden" />
            <div className="flex flex-wrap gap-2 justify-end">
              {!isRecording ? <button type="button" onClick={startRecording} disabled={!livePreview.image} className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"><Video className="w-4 h-4" /> Start Recording</button> : <button type="button" onClick={stopRecording} className="inline-flex items-center gap-2 rounded-lg bg-rose-700 px-3 py-2 text-xs font-semibold text-white animate-pulse"><StopCircle className="w-4 h-4" /> Stop Recording</button>}
              {recordingUrl && <a href={recordingUrl} download={`ACE-screen-recording-${livePreview.uid}-${Date.now()}.webm`} className="inline-flex items-center gap-2 rounded-lg border border-[#343A46] px-3 py-2 text-xs text-white"><Download className="w-4 h-4" /> Download Recording</a>}
            </div>
            <div className="min-h-[240px] max-h-[72vh] rounded-xl border border-[#343A46] bg-black flex items-center justify-center overflow-hidden">
              {livePreview.image ? <img src={livePreview.image} alt={'Live screen preview for ' + livePreview.employeeName} className="max-h-[70vh] max-w-full object-contain" /> : <p className="p-8 text-sm text-[#A1A1AA]">{livePreview.error || 'Waiting for first frame…'}</p>}
            </div>
            <div className="flex items-center justify-between gap-3 text-xs text-[#A1A1AA]">
              <span>{livePreview.error || (livePreview.capturedAt ? 'Last frame: ' + new Date(livePreview.capturedAt).toLocaleTimeString() : 'Connecting to desktop agent…')}</span>
              <span className="text-emerald-400">Session expires automatically after 5 minutes</span>
            </div>
          </section>
        </div>
      )}

      {/* Inline Signed Screenshot Lightbox Modal */}
      {viewerSnapshot && viewerUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/80 backdrop-blur-sm"
            onClick={() => {
              setViewerSnapshot(null);
              setViewerUrl('');
            }}
          />
          <div className="relative z-10 w-full max-w-4xl bg-[#151922] border border-[#292D36] rounded-2xl p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-bold text-[#FFFFFF]">
                  {viewerSnapshot.employeeName} · {viewerSnapshot.activeApp || 'Screen Capture'}
                </h3>
                <p className="text-xs text-[#A1A1AA] mt-0.5">
                  Captured {new Date(viewerSnapshot.capturedAt).toLocaleString()} · Activity {viewerSnapshot.activityPercent}% · Idle {Math.floor((viewerSnapshot.idleSeconds || 0) / 60)}m
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={viewerUrl}
                  download={`snapshot_${viewerSnapshot.id}.png`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1B1F28] border border-[#292D36] text-xs text-[#FFFFFF] rounded-lg hover:border-[#FF4634]/50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setViewerSnapshot(null);
                    setViewerUrl('');
                  }}
                  className="p-1.5 text-[#A1A1AA] hover:text-[#FFFFFF]"
                  aria-label="Close viewer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="rounded-xl overflow-hidden border border-[#292D36] bg-[#0B0D12] max-h-[70vh] flex items-center justify-center">
              <img
                src={viewerUrl}
                alt={`Captured screen for ${viewerSnapshot.employeeName}`}
                className="max-h-[68vh] w-auto object-contain"
              />
            </div>
            {viewerSnapshot.windowTitle && (
              <p className="text-xs text-[#A1A1AA]">
                Active Window: <span className="text-[#FFFFFF]">{viewerSnapshot.windowTitle}</span>
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

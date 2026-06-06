import { useEffect, useMemo, useRef, useState } from 'react';
import { Conversation } from '@elevenlabs/client';
import {
  counselorEventSource,
  createSession,
  endCall,
  getConversationToken,
  getCounselorSessions,
  getReport,
  postTranscript,
  runAnalysis,
  type CallerReport,
  type CounselorAlert,
  type CounselorSessionSummary,
  type TranscriptEntry,
} from './api';
import { renderReport } from './report';
import { urgencyToDisplayLevel } from '../shared/urgency-levels';
import { UrgencyTimelineChart } from './urgency-timeline';

type CallStatus = 'idle' | 'starting' | 'live' | 'ending' | 'ended' | 'error';
type LiveLine = TranscriptEntry & { id: string };

const toneGuidance = {
  low: 'Continue warmly. Keep questions open and brief.',
  medium: 'Slow down. Use shorter sentences. Leave more silence.',
  high: 'Use the handoff line. Stay calm and connect a counselor now.',
};

export function App() {
  const [status, setStatus] = useState<CallStatus>('idle');
  const [sessionId, setSessionId] = useState('');
  const [conversationId, setConversationId] = useState('');
  const [error, setError] = useState('');
  const [lines, setLines] = useState<LiveLine[]>([]);
  const [alert, setAlert] = useState<CounselorAlert | null>(null);
  const [report, setReport] = useState<CallerReport | null>(null);
  const [counselorSessions, setCounselorSessions] = useState<CounselorSessionSummary[]>([]);
  const [selectedCounselorSessionId, setSelectedCounselorSessionId] = useState('');
  const [timelineExpanded, setTimelineExpanded] = useState(false);
  const [priorCasesExpanded, setPriorCasesExpanded] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const conversationRef = useRef<any>(null);
  const startedAtRef = useRef<number>(0);
  const sessionRef = useRef('');

  const elapsedSeconds = useMemo(() => {
    if (!startedAtRef.current) return 0;
    return Math.floor((Date.now() - startedAtRef.current) / 1000);
  }, [status, lines.length]);

  const refreshCounselorQueue = async (preferSessionId?: string) => {
    try {
      const { sessions } = await getCounselorSessions();
      setCounselorSessions(sessions);
      setSelectedCounselorSessionId((current) => {
        if (preferSessionId && sessions.some((session) => session.session_id === preferSessionId)) {
          return preferSessionId;
        }
        if (current && sessions.some((session) => session.session_id === current)) {
          return current;
        }
        return '';
      });
    } catch (err) {
      console.warn('Failed to load counselor queue', err);
    }
  };

  useEffect(() => {
    void refreshCounselorQueue();
  }, []);

  useEffect(() => {
    const events = counselorEventSource();
    events.addEventListener('counselor_alert', (event) => {
      const nextAlert = JSON.parse((event as MessageEvent).data) as CounselorAlert;
      setAlert(nextAlert);
      void refreshCounselorQueue(
        nextAlert.session_id === sessionRef.current ? nextAlert.session_id : undefined,
      );
      if (nextAlert.session_id === sessionRef.current) {
        void sendContextUpdate(nextAlert);
      }
    });
    events.onerror = () => {
      console.warn('Counselor event stream disconnected; browser will retry.');
    };
    return () => events.close();
  }, []);

  const selectedCounselorSession =
    counselorSessions.find((session) => session.session_id === selectedCounselorSessionId) ?? null;
  const counselorAssessment = selectedCounselorSession
    ? summaryToAlert(selectedCounselorSession)
    : sessionId && alert?.session_id === sessionId
      ? alert
      : null;

  async function startCall() {
    setError('');
    setReport(null);
    setTranscriptOpen(false);
    document.getElementById('reportPanel')?.classList.remove('visible');
    setStatus('starting');

    try {
      await navigator.mediaDevices.getUserMedia({ audio: true });
      const [{ sessionId: newSessionId }, elevenSession] = await Promise.all([
        createSession(),
        getConversationToken(),
      ]);
      setSessionId(newSessionId);
      sessionRef.current = newSessionId;
      startedAtRef.current = Date.now();
      setLines([]);

      let activeConversationId = '';
      const conversation = await Conversation.startSession({
        conversationToken: elevenSession.conversation_token,
        onConnect: () => setStatus('live'),
        onDisconnect: () => {
          if (status !== 'ending') setStatus('ended');
        },
        onError: (message: unknown) => {
          setError(String(message));
          setStatus('error');
        },
        onMessage: (message: unknown) => {
          void handleElevenLabsMessage(newSessionId, activeConversationId || undefined, message);
        },
      });

      conversationRef.current = conversation;
      activeConversationId =
        typeof (conversation as any).getId === 'function' ? (conversation as any).getId() : '';
      if (activeConversationId) setConversationId(activeConversationId);
      void refreshCounselorQueue(newSessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus('error');
    }
  }

  async function handleElevenLabsMessage(
    activeSessionId: string,
    activeConversationId: string | undefined,
    message: unknown,
  ) {
    const parsed = parseElevenLabsMessage(message);
    if (!parsed.text) return;

    const entry: TranscriptEntry = {
      sessionId: activeSessionId,
      conversationId: activeConversationId,
      role: parsed.role,
      text: parsed.text,
      isFinal: parsed.isFinal,
      source: 'elevenlabs',
      timestamp: new Date().toISOString(),
      elapsedSeconds: Math.floor((Date.now() - startedAtRef.current) / 1000),
    };

    setLines((current) => [...current, { ...entry, id: crypto.randomUUID() }].slice(-80));
    if (entry.isFinal) {
      await postTranscript(entry);
    }
  }

  async function sendContextUpdate(nextAlert: CounselorAlert) {
    const conversation = conversationRef.current;
    if (!conversation || typeof conversation.sendContextualUpdate !== 'function') return;

    const text = `Background counselor-state update. Urgency: ${nextAlert.urgency}. Trajectory: ${
      nextAlert.trajectory
    }. Recommended action: ${nextAlert.recommended_action}. Guidance: ${toneGuidance[nextAlert.urgency]}`;
    conversation.sendContextualUpdate(text);
  }

  async function endCurrentCall() {
    if (!sessionId) return;
    setStatus('ending');
    setError('');
    try {
      if (conversationRef.current?.endSession) {
        await conversationRef.current.endSession();
      }
      const durationSeconds = Math.floor((Date.now() - startedAtRef.current) / 1000);
      const finalReport = await endCall(sessionId, { conversationId, durationSeconds });
      setReport(finalReport);
      renderReport(finalReport);
      document.getElementById('reportPanel')?.classList.add('visible');
      void refreshCounselorQueue(sessionId);
      setStatus('ended');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus('error');
    }
  }

  async function forceAnalysis() {
    if (!sessionId) return;
    try {
      const next = await runAnalysis(sessionId);
      setAlert({
        session_id: sessionId,
        timestamp: new Date().toISOString(),
        urgency: next.urgency,
        trajectory: next.trajectory,
        prank_likelihood: next.prank_likelihood,
        safety_flags: next.safety_flags,
        recommended_action: next.recommended_action,
        reasoning: next.reasoning,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function openCounselorReport(targetSessionId: string) {
    try {
      const counselorReport = await getReport(targetSessionId);
      setReport(counselorReport);
      renderReport(counselorReport);
      setTranscriptOpen(false);
      document.getElementById('reportPanel')?.classList.add('visible');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function resetCall() {
    setStatus('idle');
    setSessionId('');
    setConversationId('');
    setLines([]);
    setAlert(null);
    setReport(null);
    setError('');
    sessionRef.current = '';
    startedAtRef.current = 0;
    document.getElementById('reportPanel')?.classList.remove('visible');
  }

  return (
    <>
      <main className="app-shell">
        <section className="call-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Maya voice intake</p>
              <h1>Pre-triage console</h1>
            </div>
            <StatusPill status={status} />
          </div>

          {status === 'live' || status === 'ending' ? (
            <div className="call-duration">Call duration · {formatDuration(elapsedSeconds)}</div>
          ) : null}

          <div className="controls">
            <button className="primary-btn" onClick={startCall} disabled={status === 'starting' || status === 'live'}>
              Start browser call
            </button>
            <button className="danger-btn" onClick={endCurrentCall} disabled={!sessionId || status !== 'live'}>
              End and report
            </button>
            <button className="ghost-btn" onClick={forceAnalysis} disabled={!sessionId || !lines.length}>
              Run analysis now
            </button>
          </div>

          {error ? <div className="error-box">{error}</div> : null}

          <div className="transcript-pane">
            <div className="pane-title">Live transcript</div>
            <div className="transcript-lines">
              {lines.length ? (
                lines.map((line) => (
                  <div key={line.id} className={`line ${line.role}`}>
                    <span>{line.role === 'caller' ? 'Caller' : 'Maya'}</span>
                    <p>{line.text}</p>
                  </div>
                ))
              ) : (
                <div className="empty-state">Transcript events will appear when the ElevenLabs session starts.</div>
              )}
            </div>
          </div>
        </section>

        <aside className="counselor-panel">
          <div className="panel-heading compact">
            <div>
              <p className="eyebrow">Counselor workspace</p>
              <h2>Case assessment</h2>
            </div>
          </div>

          <div className="counselor-focus">
            <Assessment alert={counselorAssessment} />
            {selectedCounselorSession ? (
              <div className="timeline-section">
                <button
                  className="ghost-btn timeline-toggle"
                  type="button"
                  onClick={() => setTimelineExpanded((open) => !open)}
                >
                  {timelineExpanded ? 'Hide urgency timeline' : 'Show urgency timeline'}
                </button>
                {timelineExpanded ? (
                  <UrgencyTimelineChart
                    snapshots={selectedCounselorSession.urgency_timeline ?? []}
                    durationSeconds={selectedCounselorSession.duration_seconds ?? 0}
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="handoff-box">
            <div className="pane-title">Tone guidance</div>
            <p>
              {counselorAssessment
                ? toneGuidance[counselorAssessment.urgency]
                : 'Assessment updates as callers speak or when you select a prior case.'}
            </p>
          </div>

          {selectedCounselorSession ? (
            <div className="handoff-box">
              <div className="pane-title">Handoff</div>
              {selectedCounselorSession.transcript_summary ? (
                <p className="queue-summary">{selectedCounselorSession.transcript_summary}</p>
              ) : (
                <p className="queue-summary muted">Report summary will appear after the call ends.</p>
              )}
              {selectedCounselorSession.has_report ? (
                <button
                  className="primary-btn queue-report-btn"
                  type="button"
                  onClick={() => void openCounselorReport(selectedCounselorSession.session_id)}
                >
                  Open handoff report
                </button>
              ) : (
                <p className="queue-summary muted">Call still in progress — live assessment above.</p>
              )}
            </div>
          ) : null}

          <PriorCasesSection
            sessions={counselorSessions}
            expanded={priorCasesExpanded}
            selectedSessionId={selectedCounselorSessionId}
            activeSessionId={sessionId}
            onToggle={() => setPriorCasesExpanded((open) => !open)}
            onRefresh={() => void refreshCounselorQueue()}
            onSelect={(id) => {
              setSelectedCounselorSessionId(id);
              setTimelineExpanded(false);
            }}
          />
        </aside>
      </main>

      <ReportPanel
        transcriptOpen={transcriptOpen}
        report={report}
        onTranscript={() => setTranscriptOpen((open) => !open)}
        onNewCall={resetCall}
      />
    </>
  );
}

function summaryToAlert(session: CounselorSessionSummary): CounselorAlert {
  return {
    session_id: session.session_id,
    timestamp: session.ended_at || session.started_at,
    urgency: session.urgency,
    trajectory: session.trajectory,
    prank_likelihood: session.prank_likelihood,
    safety_flags: session.safety_flags,
    recommended_action: session.recommended_action,
    reasoning: session.reasoning,
  };
}

function PriorCasesSection({
  sessions,
  expanded,
  selectedSessionId,
  activeSessionId,
  onToggle,
  onRefresh,
  onSelect,
}: {
  sessions: CounselorSessionSummary[];
  expanded: boolean;
  selectedSessionId: string;
  activeSessionId: string;
  onToggle: () => void;
  onRefresh: () => void;
  onSelect: (sessionId: string) => void;
}) {
  return (
    <section className="prior-cases-section handoff-box">
      <div className="prior-cases-header">
        <button className="prior-cases-toggle" type="button" onClick={onToggle} aria-expanded={expanded}>
          <span className="prior-cases-title">Prior cases</span>
          <span className="prior-cases-count">{sessions.length}</span>
          <span className={`prior-cases-chevron ${expanded ? 'open' : ''}`} aria-hidden>
            ▾
          </span>
        </button>
        <button className="ghost-btn compact" type="button" onClick={onRefresh}>
          Refresh
        </button>
      </div>
      {expanded ? (
        <div className="prior-cases-body">
          <p className="counselor-note">
            Sessions from Redis, ranked by urgency. Select one to review its assessment and report.
          </p>
          <CaseQueue
            sessions={sessions}
            selectedSessionId={selectedSessionId}
            activeSessionId={activeSessionId}
            onSelect={onSelect}
          />
        </div>
      ) : null}
    </section>
  );
}

function CaseQueue({
  sessions,
  selectedSessionId,
  activeSessionId,
  onSelect,
}: {
  sessions: CounselorSessionSummary[];
  selectedSessionId: string;
  activeSessionId: string;
  onSelect: (sessionId: string) => void;
}) {
  if (!sessions.length) {
    return <div className="case-queue empty">No sessions in Redis yet. Start a caller intake to populate the queue.</div>;
  }

  return (
    <div className="case-queue">
      {sessions.map((session) => (
        <button
          key={session.session_id}
          type="button"
          className={`queue-item ${session.urgency} ${selectedSessionId === session.session_id ? 'selected' : ''} ${
            activeSessionId === session.session_id ? 'active-call' : ''
          }`}
          onClick={() => onSelect(session.session_id)}
        >
          <div className="queue-item-top">
            <span className="queue-level">{urgencyLevelLabel(session)}</span>
            <span className={`queue-status ${session.status}`}>{session.status}</span>
          </div>
          <p className="queue-preview">
            {session.transcript_summary || session.reasoning || 'Waiting for first assessment.'}
          </p>
          <div className="queue-meta">
            <span>{formatQueueTime(session.started_at)}</span>
            <span>{session.has_report ? 'Report ready' : 'Live intake'}</span>
            {session.safety_flags.length ? <span>{session.safety_flags.length} flag(s)</span> : null}
          </div>
        </button>
      ))}
    </div>
  );
}

function urgencyLevelLabel(session: CounselorSessionSummary) {
  return urgencyToDisplayLevel(session.urgency, session.recommended_action);
}

function formatQueueTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function parseElevenLabsMessage(message: unknown): Pick<TranscriptEntry, 'role' | 'text' | 'isFinal'> {
  const value = message as Record<string, unknown>;
  const source = String(value.source || value.role || value.type || '').toLowerCase();
  const text = String(value.message || value.text || value.transcript || value.content || '').trim();
  const role = source.includes('user') || source.includes('caller') ? 'caller' : 'maya';
  const isFinal = value.is_final === false || value.final === false || value.isFinal === false ? false : true;
  return { role, text, isFinal };
}

function StatusPill({ status }: { status: CallStatus }) {
  return <div className={`status-pill ${status}`}>{status}</div>;
}

function Assessment({ alert }: { alert: CounselorAlert | null }) {
  if (!alert) {
    return (
      <div className="assessment empty">
        <div className="score-ring low">L0</div>
        <p>No assessment yet.</p>
      </div>
    );
  }

  const level = urgencyToDisplayLevel(alert.urgency, alert.recommended_action);
  return (
    <div className="assessment">
      <div className={`score-ring ${alert.urgency} ${level === 'L4' ? 'critical' : ''}`}>{level}</div>
      <div>
        <div className="assessment-row">
          <span>Urgency</span>
          <strong>{alert.urgency}</strong>
        </div>
        <div className="assessment-row">
          <span>Trajectory</span>
          <strong>{alert.trajectory}</strong>
        </div>
        <div className="assessment-row">
          <span>Prank likelihood</span>
          <strong>{alert.prank_likelihood}</strong>
        </div>
        {alert.safety_flags.length ? (
          <div className="safety-list">
            {alert.safety_flags.map((flag) => (
              <span key={flag}>{flag}</span>
            ))}
          </div>
        ) : null}
        <p className="reasoning">{alert.reasoning}</p>
      </div>
    </div>
  );
}

function ReportPanel({
  report,
  transcriptOpen,
  onTranscript,
  onNewCall,
}: {
  report: CallerReport | null;
  transcriptOpen: boolean;
  onTranscript: () => void;
  onNewCall: () => void;
}) {
  return (
    <div id="reportPanel">
      <div className="r-topbar">
        <div className="r-meta" id="r-meta" />
        <div className="caller-card" id="caller-card" />
        <div className="r-urgency-row" id="urgency-row" />
      </div>
      <div className="r-body">
        <div id="section-flags">
          <div className="sec-label">Safety Flags</div>
          <div className="flags-row" id="flags-row" />
        </div>
        <div>
          <div className="sec-label">Summary</div>
          <p className="summary-text" id="summary-text" />
        </div>
        <div id="section-moments">
          <div className="sec-label">Key Moments</div>
          <div className="moments" id="moments-list" />
        </div>
        {transcriptOpen && report ? (
          <div>
            <div className="sec-label">Full Transcript</div>
            <pre className="full-transcript">{report.full_transcript}</pre>
          </div>
        ) : null}
      </div>
      <div className="r-actions">
        <button className="btn-outline" id="btn-transcript" onClick={onTranscript}>
          View full transcript
        </button>
        <button className="btn-solid" id="btn-new-call" onClick={onNewCall}>
          New Call
        </button>
      </div>
    </div>
  );
}

function formatDuration(seconds: number) {
  const min = String(Math.floor(seconds / 60)).padStart(2, '0');
  const sec = String(seconds % 60).padStart(2, '0');
  return `${min}:${sec}`;
}

import type { CallerReport } from './api';

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;',
    };
    return entities[char]!;
  });

export function renderReport(data: CallerReport) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const fmtDuration = (s: number) => `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  const fmtDate = (iso: string) =>
    new Date(iso).toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });

  document.getElementById('r-meta')!.textContent =
    `Session #${data.session_id} · ${fmtDuration(data.duration_seconds)} · ${fmtDate(data.timestamp)} · Pre-triage complete`;

  const c = data.caller;
  const initial = c.name ? c.name[0].toUpperCase() : '?';
  const sub = [c.age ? `${c.age} yrs` : null, c.location].filter(Boolean);
  document.getElementById('caller-card')!.innerHTML = `
    <div class="caller-avatar">${escapeHtml(initial)}</div>
    <div>
      <div class="caller-name">${escapeHtml(c.name || 'Anonymous')}${
        sub.length ? ` <span class="caller-sub">· ${escapeHtml(sub.join(' · '))}</span>` : ''
      }</div>
      <div class="caller-issue">${escapeHtml(c.presenting_issue)}</div>
    </div>`;

  const urgencyLabel = {
    high: 'HIGH URGENCY',
    medium: 'MEDIUM URGENCY',
    low: 'LOW URGENCY',
  }[data.urgency_level];
  const traj = {
    escalating: { arrow: '↑', cls: 'up', label: 'Escalating' },
    flat: { arrow: '→', cls: 'flat', label: 'Stable' },
    'de-escalating': { arrow: '↓', cls: 'down', label: 'De-escalating' },
  }[data.emotional_trajectory];

  let urgencyHTML = `
    <div class="urgency-badge ${data.urgency_level}">
      <div class="u-dot"></div>${urgencyLabel}
    </div>
    <div class="trajectory">
      <span class="traj-arrow ${traj.cls}">${traj.arrow}</span>${traj.label}
    </div>
    <div class="ai-tag">AI assessed</div>`;

  if (data.prank_flag && data.safety_override) {
    urgencyHTML += `<div class="prank-banner">⚠ Prank suspected - escalated anyway due to safety content</div>`;
  }
  document.getElementById('urgency-row')!.innerHTML = urgencyHTML;

  const flagSection = document.getElementById('section-flags')!;
  if (data.safety_flags?.length) {
    document.getElementById('flags-row')!.innerHTML = data.safety_flags
      .map((f) => `<span class="flag-chip">${escapeHtml(f)}</span>`)
      .join('');
    flagSection.style.display = '';
  } else {
    flagSection.style.display = 'none';
  }

  document.getElementById('summary-text')!.textContent = data.transcript_summary;

  const momentSection = document.getElementById('section-moments')!;
  if (data.key_moments?.length) {
    document.getElementById('moments-list')!.innerHTML = data.key_moments
      .map(
        (m) => `
      <div class="moment">
        <div class="m-time">${escapeHtml(m.timestamp_in_call)}</div>
        <div>
          <div class="m-type ${m.type}">${escapeHtml(m.type.replace('_', ' '))}</div>
          <div class="m-note">${escapeHtml(m.note)}</div>
        </div>
      </div>`,
      )
      .join('');
    momentSection.style.display = '';
  } else {
    momentSection.style.display = 'none';
  }
}

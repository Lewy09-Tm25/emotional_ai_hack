import type { UrgencySnapshot } from '../shared/types';
import { levelRank, URGENCY_LEVEL_ORDER } from '../shared/urgency-levels';

function formatTime(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const min = String(Math.floor(safeSeconds / 60)).padStart(2, '0');
  const sec = String(safeSeconds % 60).padStart(2, '0');
  return `${min}:${sec}`;
}

export function UrgencyTimelineChart({
  snapshots,
  durationSeconds,
}: {
  snapshots: UrgencySnapshot[];
  durationSeconds: number;
}) {
  if (snapshots.length < 2) {
    return (
      <p className="timeline-empty">
        Urgency timeline will appear after the level changes during the call.
      </p>
    );
  }

  const width = 320;
  const height = 180;
  const pad = { left: 34, right: 12, top: 14, bottom: 28 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const maxTime = Math.max(durationSeconds, ...snapshots.map((snapshot) => snapshot.elapsed_seconds), 1);

  const x = (seconds: number) => pad.left + (seconds / maxTime) * plotWidth;
  const y = (level: UrgencySnapshot['level']) =>
    pad.top + plotHeight - (levelRank(level) / 4) * plotHeight;

  const points = snapshots.map((snapshot) => ({
    ...snapshot,
    x: x(snapshot.elapsed_seconds),
    y: y(snapshot.level),
  }));

  const stepPath = points
    .map((point, index) => {
      if (index === 0) return `M ${point.x} ${point.y}`;
      const prev = points[index - 1]!;
      return `H ${point.x} V ${point.y}`;
    })
    .join(' ');

  return (
    <div className="urgency-timeline">
      <svg viewBox={`0 0 ${width} ${height}`} className="urgency-timeline-chart" role="img" aria-label="Urgency level over time">
        {URGENCY_LEVEL_ORDER.map((level) => (
          <g key={level}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={y(level)}
              y2={y(level)}
              className="timeline-grid"
            />
            <text x={6} y={y(level) + 4} className="timeline-axis-label">
              {level}
            </text>
          </g>
        ))}
        <line
          x1={pad.left}
          x2={width - pad.right}
          y1={height - pad.bottom}
          y2={height - pad.bottom}
          className="timeline-axis"
        />
        <text x={pad.left} y={height - 8} className="timeline-axis-label">
          0:00
        </text>
        <text x={width - pad.right - 28} y={height - 8} className="timeline-axis-label">
          {formatTime(maxTime)}
        </text>
        <path d={stepPath} className="timeline-line" />
        {points.map((point) => (
          <g key={`${point.timestamp}-${point.level}`}>
            <circle cx={point.x} cy={point.y} r={4.5} className={`timeline-point ${point.urgency}`} />
            <title>
              {formatTime(point.elapsed_seconds)} · {point.level} · {point.reasoning}
            </title>
          </g>
        ))}
      </svg>
      <ul className="timeline-legend">
        {points.map((point) => (
          <li key={`${point.timestamp}-legend`}>
            <span className={`timeline-chip ${point.urgency}`}>{point.level}</span>
            <span>{formatTime(point.elapsed_seconds)}</span>
            <span>{point.reasoning}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

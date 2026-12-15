import React, { useState, useEffect } from 'react';
import { Check, CheckCircle2, RotateCcw, Sparkles, ChevronDown, ChevronRight, Zap } from 'lucide-react';
import { timeAgo, fmtDate } from './Shared.jsx';
import { api } from '../api.js';

const HOUR = 60 * 60 * 1000;

function backupAge(ts) {
  const diff = Date.now() - ts;
  if (diff < HOUR) return 'less than an hour ago';
  if (diff < 24 * HOUR) {
    const h = Math.floor(diff / HOUR);
    return `${h} hour${h !== 1 ? 's' : ''} ago`;
  }
  return timeAgo(ts);
}

// A quiet reassurance line at the bottom of the review: when the server last
// saved an automatic backup. Turns rust-coloured if it's been over two days,
// which means backups have stopped and something needs a look.
function ServerStatus() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let live = true;
    api.getInfo().then((i) => live && setInfo(i)).catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (!info) return null;
  const stale = !info.lastBackupAt || Date.now() - info.lastBackupAt > 48 * HOUR;
  return (
    <div style={{ fontSize: 12, marginTop: 18, color: stale ? 'var(--rust)' : 'var(--ink-faint)' }}>
      {info.lastBackupAt ? `Last automatic backup: ${backupAge(info.lastBackupAt)}` : 'No automatic backup yet'}
      {stale && ' — backups may have stopped; check the server.'}
      {info.version && <span style={{ color: 'var(--ink-faint)' }}> · version {info.version}</span>}
      {info.passwordRequired === false && (
        <div style={{ color: 'var(--rust)', marginTop: 6 }}>
          No password is set: anyone who can reach this server can open and change Intray. Set AUTH_PASSWORD in the
          server's .env (see "Password protection" in the README).
        </div>
      )}
    </div>
  );
}

// What got done straight from the inbox ("Yes — do it now") since the last
// review. Collapsed by default so it doesn't push the checklist down.
function QuickDoneHistory({ items, lastReview }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card" style={{ marginBottom: 18 }}>
      <button className="btn btn-ghost btn-sm" style={{ marginLeft: -10 }} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Zap size={13} /> Done in under 2 minutes {lastReview ? 'since last review' : 'so far'} ({items.length})
      </button>
      {open &&
        (items.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--ink-soft)', marginTop: 6 }}>
            Nothing yet — inbox items you answer “Yes — do it now” will be listed here.
          </div>
        ) : (
          items.map((a) => (
            <div key={a.id} style={{ marginTop: 8 }}>
              <div>{a.text}</div>
              <div style={{ fontSize: 11, color: 'var(--ink-faint)', marginTop: 2 }}>Done {fmtDate(a.completedAt)}</div>
            </div>
          ))
        ))}
    </div>
  );
}

// The classic three-phase weekly review: Get Clear, Get Current, Get
// Creative. A few steps carry a live count pulled straight from the actual
// data instead of a static hint.
const REVIEW_STEPS = [
  { id: 'loose', phase: 'Get Clear', text: 'Collect loose papers & materials', hint: 'Round up anything physical or digital that has landed on your desk, bag, or notes app since last time.' },
  { id: 'inboxzero', phase: 'Get Clear', text: 'Get your Inbox to zero', hint: 'dynamic-inbox' },
  { id: 'reviewactions', phase: 'Get Current', text: 'Review your Next Actions lists', hint: 'Cross off anything already done, and rewrite anything too vague to act on.' },
  { id: 'reviewwaiting', phase: 'Get Current', text: 'Review your Waiting For list', hint: 'dynamic-waiting' },
  { id: 'reviewprojects', phase: 'Get Current', text: 'Review every active project', hint: 'dynamic-projects' },
  { id: 'reviewcalendar', phase: 'Get Current', text: 'Look back and ahead on your calendar', hint: 'Capture any actions that fell out of recent or upcoming events.' },
  { id: 'reviewsomeday', phase: 'Get Creative', text: 'Revisit your Someday/Maybe list', hint: 'dynamic-someday' },
  { id: 'newideas', phase: 'Get Creative', text: 'Capture any new ideas or commitments', hint: "Let your mind wander — anything else you're carrying that isn't captured yet?" },
];

export default function ReviewView({ lastReview, reviewChecks, counts, quickDone = [], onToggle, onCompleteReview }) {
  const dynamicHint = (id) => {
    if (id === 'inboxzero') return counts.inbox === 0 ? 'Inbox is already at zero. Nice.' : `${counts.inbox} item${counts.inbox !== 1 ? 's' : ''} still waiting in your inbox.`;
    if (id === 'reviewwaiting') return counts.waiting === 0 ? "You're not waiting on anyone right now." : `${counts.waiting} thing${counts.waiting !== 1 ? 's' : ''} you're waiting on.`;
    if (id === 'reviewprojects') return counts.stalled === 0 ? 'Every active project has a next action.' : `${counts.stalled} project${counts.stalled !== 1 ? 's' : ''} with no next action.`;
    if (id === 'reviewsomeday') return counts.someday === 0 ? 'Nothing parked in Someday/Maybe.' : `${counts.someday} idea${counts.someday !== 1 ? 's' : ''} parked for later.`;
    return null;
  };

  const phases = ['Get Clear', 'Get Current', 'Get Creative'];
  const checkedCount = REVIEW_STEPS.filter((s) => reviewChecks[s.id]).length;

  return (
    <div>
      <div className="card" style={{ marginBottom: 18 }}>
        <div style={{ fontWeight: 600, fontSize: 14 }}>Last full review: {timeAgo(lastReview)}</div>
        <div style={{ fontSize: 12, color: 'var(--ink-soft)', marginTop: 2 }}>{checkedCount} of {REVIEW_STEPS.length} steps checked this time</div>
      </div>

      <QuickDoneHistory items={quickDone} lastReview={lastReview} />

      {phases.map((phase) => (
        <div key={phase}>
          <div className="review-phase-title">
            {phase === 'Get Clear' && <CheckCircle2 size={14} />}
            {phase === 'Get Current' && <RotateCcw size={14} />}
            {phase === 'Get Creative' && <Sparkles size={14} />}
            {phase}
          </div>
          {REVIEW_STEPS.filter((s) => s.phase === phase).map((step) => {
            const checked = !!reviewChecks[step.id];
            const hint = step.hint.startsWith('dynamic') ? dynamicHint(step.id) : step.hint;
            return (
              <div key={step.id} className={`review-step${checked ? ' done' : ''}`}>
                <button className={`checkbox-btn${checked ? ' checked' : ''}`} onClick={() => onToggle(step.id)} aria-label={step.text}>
                  {checked && <Check size={13} color="#fff" />}
                </button>
                <div>
                  <div className="review-step-text">{step.text}</div>
                  <div className="review-step-hint">{hint}</div>
                </div>
              </div>
            );
          })}
        </div>
      ))}

      <button className="btn btn-primary" style={{ marginTop: 20 }} onClick={onCompleteReview}>
        <CheckCircle2 size={15} /> Complete weekly review
      </button>

      <ServerStatus />
    </div>
  );
}

import React, { useState, useEffect, useRef } from 'react';
import { WifiOff } from 'lucide-react';
import { useGtdData } from './hooks/useGtdData.js';
import CaptureBar from './components/CaptureBar.jsx';
import TabNav from './components/TabNav.jsx';
import InboxView from './components/InboxView.jsx';
import NextActionsView from './components/NextActionsView.jsx';
import ProjectsView from './components/ProjectsView.jsx';
import WaitingView from './components/WaitingView.jsx';
import SomedayView from './components/SomedayView.jsx';
import ReviewView from './components/ReviewView.jsx';
import LoginScreen from './components/LoginScreen.jsx';
import { LoadingScreen, ErrorToast } from './components/Shared.jsx';
import { getAncestorChain } from './utils/actionTree.js';

const REVIEW_DUE_MS = 7 * 24 * 60 * 60 * 1000;

export default function App() {
  const gtd = useGtdData();
  const [activeTab, setActiveTab] = useState('inbox');
  const [pulse, setPulse] = useState(false);
  const pulseTimer = useRef(null);

  const handleCapture = (text) => {
    gtd.capture(text);
    setPulse(true);
    if (pulseTimer.current) clearTimeout(pulseTimer.current);
    pulseTimer.current = setTimeout(() => setPulse(false), 500);
  };

  const handleVoiceNote = (blob, durationMs) => {
    gtd.recordVoiceNote(blob, durationMs);
    setPulse(true);
    if (pulseTimer.current) clearTimeout(pulseTimer.current);
    pulseTimer.current = setTimeout(() => setPulse(false), 500);
  };

  useEffect(() => () => pulseTimer.current && clearTimeout(pulseTimer.current), []);

  // INSTANCE_LABEL (e.g. "TEST COPY") marks a copy that isn't the real one.
  useEffect(() => {
    document.title = gtd.instanceLabel ? `${gtd.instanceLabel} · Intray` : 'Intray';
  }, [gtd.instanceLabel]);
  const banner = gtd.instanceLabel ? <div className="instance-banner">{gtd.instanceLabel}</div> : null;

  if (gtd.loading) return <LoadingScreen />;
  if (!gtd.authed) return <LoginScreen onLogin={gtd.login} banner={banner} />;
  if (!gtd.data && gtd.offline) {
    // Opened with no connection: you can still capture (it waits on this
    // device); the lists load as soon as the server can be reached.
    return (
      <div className="gtd-app">
        {banner}
        <header className="gtd-header">
          <h1 className="gtd-title">Intray</h1>
        </header>
        <CaptureBar onCapture={handleCapture} onVoiceNote={handleVoiceNote} pendingVoiceCount={gtd.pendingVoice.length} />
        <main className="gtd-main">
        <div className="card offline-card" role="status">
          <div className="row" style={{ gap: 8 }}>
            <WifiOff size={16} color="var(--rust)" />
            <strong>Can't reach Intray right now</strong>
          </div>
          <p>
            Anything you capture above is kept on this phone and sent as soon as the connection is back. Your lists will
            appear then.
          </p>
          <button className="btn btn-sm" onClick={gtd.reload}>Try again</button>
        </div>
        </main>
        <ErrorToast message={gtd.error} />
      </div>
    );
  }
  if (!gtd.data) return <LoadingScreen />;

  const { data } = gtd;

  // Captures (typed or voice) not yet confirmed by the server show up in the
  // Inbox right away as "waiting to sync" placeholders, so nothing you
  // capture ever looks like it vanished — even with no connection.
  const pendingVoiceItems = gtd.pendingVoice.map((p) =>
    p.kind === 'text'
      ? { id: `pending-${p.clientId}`, text: p.text, createdAt: p.createdAt, _optimistic: true, _pendingSync: true }
      : {
          id: `pending-${p.clientId}`,
          text: 'Voice note',
          createdAt: p.createdAt,
          voiceNoteId: null,
          audioDurationMs: p.durationMs,
          _optimistic: true,
          _pendingVoice: true,
          _pendingSync: true,
        }
  );
  const inbox = [...data.inbox, ...pendingVoiceItems];
  const inboxCount = inbox.length;
  const nextCount = data.actions.filter((a) => a.status === 'next').length;
  const activeProjects = data.projects.filter((p) => p.status === 'active');
  const stalledCount = activeProjects.filter((p) => !data.actions.some((a) => a.projectId === p.id && a.status === 'next')).length;
  const waitingCount = data.waiting.length;
  const somedayCount = data.someday.length;
  const reviewDue = !data.lastReview || Date.now() - data.lastReview > REVIEW_DUE_MS;
  // Inbox items answered "Yes — do it now" since the last completed review
  // (all of them if there has never been one), newest first.
  const quickDoneSinceReview = data.actions
    .filter((a) => a.quickDone && a.status === 'done' && (!data.lastReview || a.completedAt > data.lastReview))
    .sort((a, b) => b.completedAt - a.completedAt);

  const counts = {
    inbox: inboxCount,
    next: nextCount,
    projects: activeProjects.length,
    waiting: waitingCount,
    someday: somedayCount,
    stalled: stalledCount,
  };

  // Candidates for "attach this inbox item to an existing action" — every
  // open action at any depth, labeled with its full nesting path so it's
  // clear what you're attaching to.
  const openActionOptions = data.actions
    .filter((a) => a.status === 'next')
    .map((a) => ({
      id: a.id,
      label: [...getAncestorChain(data.actions, a), a].map((x) => x.text).join(' › '),
    }));

  return (
    <div className="gtd-app">
      {banner}
      <header className="gtd-header">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h1 className="gtd-title">Intray</h1>
            <div className="gtd-tagline">Capture now. Decide later. Do what matters.</div>
          </div>
          {gtd.authRequired && (
            <button className="btn btn-ghost btn-sm" onClick={gtd.logout}>Sign out</button>
          )}
        </div>
      </header>

      <CaptureBar onCapture={handleCapture} onVoiceNote={handleVoiceNote} pendingVoiceCount={gtd.pendingVoice.length} />
      <TabNav activeTab={activeTab} setActiveTab={setActiveTab} counts={counts} pulse={pulse} reviewDue={reviewDue} />

      <main className="gtd-main">
        {activeTab === 'inbox' && (
          <InboxView
            inbox={inbox}
            savedRecordings={data.savedRecordings}
            contexts={data.contexts}
            projects={data.projects}
            openActionOptions={openActionOptions}
            onResolve={(item, resolution) => gtd.processInboxItem(item.id, resolution)}
            onAddContext={gtd.addContext}
            onDeleteRecording={gtd.deleteSavedRecording}
          />
        )}
        {activeTab === 'next' && (
          <NextActionsView
            actions={data.actions}
            projects={activeProjects}
            allProjects={data.projects}
            contexts={data.contexts}
            onComplete={gtd.completeAction}
            onUndo={gtd.undoAction}
            onDelete={gtd.deleteAction}
            onEdit={gtd.editAction}
            onAdd={(text, context, projectId) => gtd.addAction({ text, context, projectId })}
            onAddSubAction={(parentActionId, text, context) => gtd.addAction({ text, context, parentActionId })}
            onAddContext={gtd.addContext}
          />
        )}
        {activeTab === 'projects' && (
          <ProjectsView
            projects={data.projects}
            actions={data.actions}
            contexts={data.contexts}
            onAdd={(name, outcome) => gtd.addProject({ name, outcome })}
            onCompleteProject={gtd.completeProject}
            onReopenProject={gtd.reopenProject}
            onEditProject={gtd.editProject}
            onCompleteAction={gtd.completeAction}
            onDeleteAction={gtd.deleteAction}
            onEditAction={gtd.editAction}
            onAddAction={(projectId, text, context) => gtd.addAction({ text, context, projectId })}
            onAddSubAction={(parentActionId, text, context) => gtd.addAction({ text, context, parentActionId })}
            onAddContext={gtd.addContext}
          />
        )}
        {activeTab === 'waiting' && (
          <WaitingView
            waiting={data.waiting}
            contexts={data.contexts}
            projects={activeProjects}
            onDone={gtd.resolveWaiting}
            onConvertToAction={(item, text, context, projectId) => gtd.convertWaiting(item.id, { text, context, projectId })}
            onAdd={(text, who) => gtd.addWaiting({ text, who })}
            onAddContext={gtd.addContext}
          />
        )}
        {activeTab === 'someday' && (
          <SomedayView
            someday={data.someday}
            onActivate={(item, outcome) => gtd.activateSomeday(item.id, outcome)}
            onDelete={gtd.deleteSomeday}
            onAdd={gtd.addSomeday}
          />
        )}
        {activeTab === 'review' && (
          <ReviewView
            lastReview={data.lastReview}
            reviewChecks={data.reviewChecks}
            counts={counts}
            quickDone={quickDoneSinceReview}
            onToggle={gtd.toggleReviewCheck}
            onCompleteReview={gtd.completeReview}
          />
        )}
      </main>

      <ErrorToast message={gtd.error} />
    </div>
  );
}

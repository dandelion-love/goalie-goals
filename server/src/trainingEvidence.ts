import { instanceMatches, type HistoryService } from './history.js';
import { DATE_RE } from './training.js';

function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function evidenceRange(from: unknown, through: unknown) {
  return calendarDate(from) && calendarDate(through) && from <= through ? { from, through } : null;
}

export async function trainingEvidence(history: HistoryService, range: { from: string; through: string }) {
  const snapshot = await history.store.readinessSnapshot();
  if (!snapshot) return null;

  const instances = new Map(snapshot.instances.map(instance => [instance.id, instance]));
  const selected = snapshot.records.filter(record => range.from <= record.date && record.date <= range.through)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const selectedIds = new Set(selected.map(record => record.id));
  const sessions = selected.map(record => {
    const instance = record.instanceId ? instances.get(record.instanceId) : undefined;
    const bound = !!instance && instance.recordId === record.id && instanceMatches(instance, record);
    const order = bound && instance.late === false ? instance.sequence ?? null : null;
    const view = history.view(record);
    return {
      sessionRef: record.id,
      date: record.date,
      outcome: record.outcome === 'hurt' ? 'safety-stop' : record.outcome,
      order,
      exercises: record.cards.map((card, index) => ({
        cardId: card.cardId,
        version: card.itemVersion,
        name: card.name,
        setsEnded: card.setsDone,
        setsPlanned: card.setsPlanned,
        target: card.dose,
        counts: bound ? card.actualCounts ?? null : null,
        timers: bound ? card.timerSets ?? null : null,
        setFeedback: bound ? view.cards[index].setFeedback ?? null : null,
        legacyPositiveCueCount: card.setFeedback === undefined ? card.cueIds.length : null,
        parentConfirmedSquatSets: bound && card.cardId === 'squat-to-box' ? card.squatSets ?? null : null,
      })),
    };
  });

  const comparison = await history.comparisons(snapshot);
  const point = (value: (typeof comparison.comparisons)[number]['baseline']) => {
    if (!value) return { state: 'unavailable' as const };
    if (!selectedIds.has(value.session.id)) return { state: 'outside-range' as const };
    return { state: 'included' as const, value: value.value, sessionRef: value.session.id };
  };
  const comparisons = comparison.comparisons.flatMap(row => {
    const baseline = point(row.baseline);
    const latest = point(row.latest);
    if (baseline.state !== 'included' && latest.state !== 'included') return [];
    return [{
      cardId: row.cardId, version: row.itemVersion, source: row.source, unit: row.unit,
      set: row.set, side: row.side, state: row.state, baseline, latest,
    }];
  });

  return {
    schemaVersion: 1,
    coverage: {
      ...range,
      basis: 'synced-session-history',
      completeness: 'synced-records-only',
      unsyncedPractice: 'unknown',
      outOfRangeEvidence: 'excluded',
      sessions: sessions.length,
    },
    definitions: {
      setsEnded: 'Sets that ended in the player, including early ends.',
      order: 'Server start sequence for a bound online practice. Null means its occurrence order is uncertain.',
      counts: 'Work entered by the keeper for a set and side.',
      timers: 'Device countdown evidence. A countdown does not observe movement or form.',
      setFeedback: 'A positive cue selected in the session player, with the approved cue identifier and set.',
      parentConfirmedSquatSets: 'Separate parent confirmation for the squat pilot. Array position is the set number beginning at one.',
      unknown: 'Null evidence was unavailable. A side number does not identify left or right.',
      comparison: 'The comparison describes one set and side. Match card version, source, unit, set and side. Outside-range points are withheld.',
      cardTrend: 'The exercise card uses fully recorded work: every planned set and side needs a compatible count or completed timer. A newer incomplete or stopped attempt with recorded work withholds the trend. Progression eligibility is a separate parent-reviewed decision.',
    },
    sessions,
    comparisons,
  };
}

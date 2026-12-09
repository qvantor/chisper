import React from 'react';
import { BehaviorSubject, distinctUntilChanged, map } from 'rxjs';
import { MdCheck } from 'react-icons/md';
import type { MenuProps } from 'antd';
import { Section, VelocityCurve, VelocityDot } from '@chisper/ui-kit';
import { useBehaviorSubject, useBehaviorSubjectField, useObservable } from '@chisper/rxjs-react';
import { ENVELOPE_CURVE_MAX, VELOCITY_DEFAULTS } from '@chisper/preset-schema';
import { useEnvelopes } from '../../common/modules';
import { SynthContext } from '../../common/modules/synth';
import type { FxNote } from '../../fx/effects/fx-modulation';
import { SourceTabs } from '../../modulation/source-tabs';
import { NoteChart } from './note-chart';

// without the synth (a spec of the section) no note is played
const NO_NOTE = new BehaviorSubject<FxNote | null>(null);
// the sources of its tabs: the same array on every render (the tabs count their routes by it)
const SOURCES = ['velo', 'note'] as const;

// the dot of the last note pressed on the curve (the fx and the marks of the knobs follow it): a note renders it
// alone, not the chart
const NoteVelocityDot = ({ k }: { k: number }) => {
  const $fxNote = React.useContext(SynthContext)?.[0].$fxNote ?? NO_NOTE;
  const $share = React.useMemo(
    () =>
      $fxNote.pipe(
        map((note) => note?.velocity ?? null),
        distinctUntilChanged()
      ),
    [$fxNote]
  );
  const velocity = useObservable($share, $fxNote.value?.velocity ?? null);
  return velocity === null ? null : <VelocityDot k={k} velocity={velocity} />;
};

// the curve of VELO (the level over the velocity of a note) with the dot of the last note, and Amp, the share of the
// volume it takes
const Velocity = () => {
  const [{ $velocity }, { setVelocity }] = useEnvelopes();
  const { amp, k } = useBehaviorSubject($velocity);
  return (
    <VelocityCurve
      k={k}
      curveMax={ENVELOPE_CURVE_MAX}
      onCurveChange={(value) => setVelocity('k', value)}
      amp={amp}
      onAmpChange={(value) => setVelocity('amp', value)}
      defaultAmp={VELOCITY_DEFAULTS.amp}
      ampTarget='vel.amp'
    >
      <NoteVelocityDot k={k} />
    </VelocityCurve>
  );
};

// the curve of NOTE over the keys, its points edited on the chart
const Note = () => {
  const [{ $note }, { setNotePoints }] = useEnvelopes();
  const points = useBehaviorSubjectField($note, 'points');
  return <NoteChart points={points} onChange={setNotePoints} />;
};

// VELO and NOTE right of the LFO section: a tab selects its source (the knobs show its routes) and shows it, dragged
// onto a knob it assigns it. VELO: the curve of the velocity and Amp; NOTE: the curve of the key, its menu (a right
// click on its tab, a long press on a touch screen) Legato (Portamento Time) and Init Graph. A note reads them when it
// is pressed
export const VelocitySection = () => {
  const [{ $note, $velocityTab }, { setNoteLegato, initNoteGraph }] = useEnvelopes();
  const shown = useBehaviorSubject($velocityTab);
  // (Legato alone: a drag of the points renders the chart, not the tabs)
  const legato = useBehaviorSubjectField($note, 'legato');
  const menus = React.useMemo(
    (): { note: MenuProps } => ({
      note: {
        items: [
          { key: 'legato', label: 'Legato (Portamento Time)', icon: legato ? <MdCheck /> : <span /> },
          { key: 'init', label: 'Init Graph' },
        ],
        onClick: ({ key }) => (key === 'legato' ? setNoteLegato(!legato) : initNoteGraph()),
      },
    }),
    [legato, setNoteLegato, initNoteGraph]
  );
  return (
    <Section
      plain
      name={<SourceTabs label='Velocity and note' sources={SOURCES} shown={shown} menus={menus} />}
    >
      {shown === 'note' ? <Note /> : <Velocity />}
    </Section>
  );
};

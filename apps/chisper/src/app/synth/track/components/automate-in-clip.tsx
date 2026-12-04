import React from 'react';
import { combineLatest, distinctUntilChanged, map } from 'rxjs';
import { MdShowChart } from 'react-icons/md';
import { ControlActionsApi, ControlActionsContext } from '@chisper/ui-kit';
import { MidiLearnModelContext } from '../../common/midi-learn/midi-learn';
import { takesSource, useModulation } from '../../common/modules/modulation';
import { MOD_TARGETS } from '../../common/modulation/modulation-targets';
import { sourceLabel } from '../../envelope/envelope-colors';
import { useTrack } from '../modules/track';
import { AUTOMATE_BLOCKED, automatePlan } from '../automate-knob';

// Automate in clip in the menu of every knob a macro can move (desktop): the roll open on the line of the one macro on
// the knob, else of a free macro routed to it (automateKnob of the track); disabled, why. Its value the macro. Read as
// a menu opens (the routes, the macros and the lines as they are then), a menu open told of their changes, of those
// since it rendered too (its subscription tells them as they are once: a render more as it opens): nothing else renders
// as they change (a macro moved, a route, a point of a line)
export const AutomateInClip = ({ children }: React.PropsWithChildren) => {
  const [{ $routes, $macros, $macroNames }] = useModulation();
  const [{ $clip }, { automateKnob }] = useTrack();
  const midiLearn = React.useContext(MidiLearnModelContext);
  const api = React.useMemo(
    (): ControlActionsApi => ({
      items: (target) => {
        if (!takesSource('macro1', target)) return [];
        const plan = automatePlan(
          { routes: $routes.value, levels: $macros.value, auto: $clip.value.auto },
          target
        );
        // the knob by its section (Osc 1 Wave)
        const name = midiLearn?.[0].targets.get(target)?.name() ?? MOD_TARGETS[target].label;
        return [
          {
            id: 'automate',
            label: 'Automate in clip',
            icon: <MdShowChart aria-hidden />,
            // (a free macro by its number: a name left from routes gone since is not its, the knob names it)
            detail: 'macro' in plan ? sourceLabel(plan.macro, plan.add ? [] : $macroNames.value) : null,
            ...('blocked' in plan && { disabled: true, why: AUTOMATE_BLOCKED[plan.blocked] }),
            onSelect: () => automateKnob(target, name),
          },
        ];
      },
      subscribe: (listener) => {
        const auto$ = $clip.pipe(
          map((clip) => clip.auto),
          distinctUntilChanged()
        );
        const subscription = combineLatest([$routes, $macros, $macroNames, auto$]).subscribe(listener);
        return () => subscription.unsubscribe();
      },
    }),
    [$routes, $macros, $macroNames, $clip, midiLearn, automateKnob]
  );
  return <ControlActionsContext.Provider value={api}>{children}</ControlActionsContext.Provider>;
};

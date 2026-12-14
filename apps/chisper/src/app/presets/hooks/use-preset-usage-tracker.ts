import React from 'react';
import { interval, distinctUntilChanged, filter, map, merge } from 'rxjs';
import { USAGE_LISTEN_SECONDS, USAGE_STAY_SECONDS, UsageRequest } from '@chisper/preset-schema';
import { useInputController, useSynthCore } from '../../synth/common/modules';
import { CurrentPreset, usePresets } from '../modules/presets';

const NOTE_ACTIVITY_MS = 30 * 1000;

export type UsageEvent = Pick<UsageRequest, 'presetId' | 'event'>;

// a listen: USAGE_LISTEN_SECONDS a preset was actually played (audio is running, tab is visible and a note is held or
// was played or released recently), a stay: USAGE_STAY_SECONDS, both without switching to another preset, each sent
// once, when it is reached, to `report` (UsageReporter sends it). Presets skipped sooner (stepping with ◀ ▶, trying
// the presets of a list) are not counted: the top is stepped through the most, their listens would weigh against it.
// The score is the share of listeners who stayed (see recompute-scores). The preset opened on start is not counted:
// its listeners didn't choose it; nor is one PLAY ALL of a pack opened after the one before while PLAY ALL plays on
// (its clip passes, the next follows: a pack heard through would weigh on its presets and itself), counted from 0 once
// PLAY ALL is off. The notes of a clip heard one pass alone (a sound effect, PLAY ALL) are heard, not played: nothing
// counts from one of them (nor from its release, the end of its pass or a Stop) until the user plays a note (a clip
// heard in a loop plays on as the user's: its notes count); a sound effect heard once has no stay to come
export const usePresetUsageTracker = (report: (usage: UsageEvent) => void) => {
  const [{ audioCtx }] = useSynthCore();
  const [{ $onPress, $onRelease, $pressed }] = useInputController();
  const [{ $current }, { heardOnce }] = usePresets();
  // the latest callback: a new one doesn't restart the count
  const reportRef = React.useRef(report);
  reportRef.current = report;

  React.useEffect(() => {
    let lastNoteAt = 0;
    // the last note pressed was of a clip heard one pass alone
    let heard = false;
    // played seconds of the current preset since it was opened, kept while the tab is hidden
    let playedSeconds = 0;
    // a held note (a pad, a drone) keeps the preset played
    const holding = () => Object.values($pressed.value).some((notes) => notes.length > 0);

    const subscriptions = [
      merge($onPress, $onRelease).subscribe(() => {
        lastNoteAt = Date.now();
      }),
      $onPress.subscribe(({ source }) => {
        heard = source === 'track' && heardOnce();
      }),
      // another preset (or Init) ends the listen and the stay; the preset opened on start counts once it is chosen
      $current
        .pipe(
          map((current) => current?.id),
          distinctUntilChanged()
        )
        .subscribe(() => {
          playedSeconds = 0;
        }),
      interval(1000)
        .pipe(
          map(() => $current.value),
          filter(
            (current): current is CurrentPreset =>
              current !== null &&
              !current.auto &&
              !current.advanced &&
              audioCtx.state === 'running' &&
              document.visibilityState === 'visible' &&
              !heard &&
              (holding() || Date.now() - lastNoteAt < NOTE_ACTIVITY_MS)
          )
        )
        .subscribe(({ id }) => {
          playedSeconds++;
          if (playedSeconds === USAGE_LISTEN_SECONDS) reportRef.current({ presetId: id, event: 'listen' });
          if (playedSeconds === USAGE_STAY_SECONDS) reportRef.current({ presetId: id, event: 'stay' });
        }),
    ];
    return () => subscriptions.forEach((subscription) => subscription.unsubscribe());
  }, [audioCtx, $onPress, $onRelease, $pressed, $current, heardOnce]);
};

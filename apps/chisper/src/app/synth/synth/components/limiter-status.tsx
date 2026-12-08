import { useEffect } from 'react';
import toast from 'react-hot-toast';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { Key, ToastAsk } from '../../../common/components';
import { useSynthCore } from '../../common/modules';
import { STAGE_NAMES } from '../../common/master/master-stage';

const LIMITER_TOAST = 'limiter-failed';

// the synth is silent without the last stage of its master (the limiter, or the soft clip in its place, Settings): a
// failed one shows a toast, named by its mode, on every screen until it loads again, its Retry loads it (with the
// oscillators, if they failed too). An unsupported one isn't shown: the oscillators need the same, they tell why over
// their waves (OscillatorStatus). Renders nothing
export const LimiterStatus = () => {
  const [{ masterLimiter, $masterStage }, { retryAudio }] = useSynthCore();
  const failed = useBehaviorSubject(masterLimiter.$status) === 'failed';
  const stage = useBehaviorSubject($masterStage);

  useEffect(() => {
    if (!failed) return undefined;
    toast.error(
      <ToastAsk text={`No sound: the master ${STAGE_NAMES[stage]} failed`}>
        <Key onClick={retryAudio}>Retry</Key>
      </ToastAsk>,
      { id: LIMITER_TOAST, duration: Infinity }
    );
    return () => toast.dismiss(LIMITER_TOAST);
  }, [failed, stage, retryAudio]);

  return null;
};

import { readStored, writeStored } from '../../../common/services';
import { MASTER_STAGES, MasterStage } from '../chain/chain-params';

// The last stage of the master, a setting of the machine as the latency is (localStorage, not a preset, the url
// nor a tab): the limiter (clean peaks, 2.3 ms later) or the soft clip (2.3 ms sooner, loud peaks saturate). It
// changes as the sound plays, no reload; where the storage keeps nothing the choice lasts until the reload. A value
// no one knows is the limiter
const KEY = 'masterStage';

const isStage = (value: unknown): value is MasterStage => MASTER_STAGES.some((stage) => stage === value);

export const readMasterStage = () => readStored<MasterStage>('localStorage', KEY, 'limiter', isStage);

export const keepMasterStage = (stage: MasterStage) => writeStored('localStorage', KEY, stage);

// the stage as the texts name it (a failure, the notes of an export)
export const STAGE_NAMES: Record<MasterStage, string> = { limiter: 'limiter', clipper: 'soft clip' };

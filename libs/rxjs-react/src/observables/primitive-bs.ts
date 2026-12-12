import { BehaviorSubject } from 'rxjs';
import { Snapshotable } from '../types';

export class PrimitiveBS<T extends string | boolean | number | null | undefined>
  extends BehaviorSubject<T>
  implements Snapshotable
{
  readonly __snapshotable = true as const;
}

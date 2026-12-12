import { BehaviorSubject } from 'rxjs';
import { Snapshotable } from '../types';

export class ObjectBS<T extends Record<any, unknown>> extends BehaviorSubject<T> implements Snapshotable {
  readonly __snapshotable = true as const;
}

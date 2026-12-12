import { BehaviorSubject } from 'rxjs';
import { Snapshotable } from '../types';

export class ArrayBS<T extends Array<unknown>> extends BehaviorSubject<T> implements Snapshotable {
  readonly __snapshotable = true as const;
}

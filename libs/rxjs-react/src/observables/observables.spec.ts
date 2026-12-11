import { BehaviorSubject } from 'rxjs';
import { isSnapshotable } from './snapshotable';
import { ArrayBS, ObjectBS, PrimitiveBS } from './index';

describe('snapshotable BehaviorSubjects', () => {
  it('are BehaviorSubjects marked as snapshotable', () => {
    [new PrimitiveBS(1), new ArrayBS([1]), new ObjectBS({ a: 1 })].forEach((subject) => {
      expect(subject).toBeInstanceOf(BehaviorSubject);
      expect(isSnapshotable(subject)).toBe(true);
    });
    expect(isSnapshotable(new BehaviorSubject(1))).toBe(false);
  });
});

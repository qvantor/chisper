import { isRecord } from '../utils';
import { Snapshotable } from '../types';

export const isSnapshotable = (value: unknown): value is Snapshotable =>
  isRecord(value) && '__snapshotable' in value;

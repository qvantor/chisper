// a subject whose value is persisted state: a snapshot plugin emits a change when it does
export interface Snapshotable {
  readonly __snapshotable: true;
}

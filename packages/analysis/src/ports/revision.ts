/** An acquired PR no longer names the commits shown in the current review. */
export class RevisionMismatchError extends Error {
  constructor(message = 'The PR has a new head/base. Load it and start a new conversation; earlier answers remain pinned to their old revision.') { super(message); this.name = 'RevisionMismatchError'; }
}

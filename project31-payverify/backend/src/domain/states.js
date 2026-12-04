// Submission state machine. Every status change goes through assertTransition().
//
//  QUEUED ──assign──> PENDING_REVIEW ──verify──> VERIFIED ──ack──> ACKNOWLEDGED ──close──> CLOSED
//    ^                    │   │                                ^
//    │                    │   └──reject──> REJECTED ──ack──────┘
//    │                    └──exception──> EXCEPTION
//    └──────────requeue (staff)──────────────┘   EXCEPTION ──reject (staff)──> REJECTED
//  New submissions whose reference fingerprint matches another student's active submission
//  start in EXCEPTION (DUPLICATE_REFERENCE) for human review.

export const STATUS = Object.freeze({
  QUEUED: 'QUEUED',
  PENDING_REVIEW: 'PENDING_REVIEW',
  VERIFIED: 'VERIFIED',
  REJECTED: 'REJECTED',
  EXCEPTION: 'EXCEPTION',
  ACKNOWLEDGED: 'ACKNOWLEDGED',
  CLOSED: 'CLOSED',
});

const TRANSITIONS = {
  QUEUED: ['PENDING_REVIEW'],
  PENDING_REVIEW: ['VERIFIED', 'REJECTED', 'EXCEPTION', 'QUEUED'],
  EXCEPTION: ['QUEUED', 'REJECTED'],
  VERIFIED: ['ACKNOWLEDGED'],
  REJECTED: ['ACKNOWLEDGED'],
  ACKNOWLEDGED: ['CLOSED'],
  CLOSED: [],
};

// Statuses that block a new submission with the same reference.
export const ACTIVE_STATUSES = ['QUEUED', 'PENDING_REVIEW', 'EXCEPTION', 'VERIFIED', 'ACKNOWLEDGED', 'CLOSED'];

// Statuses the student is told about by notification.
export const NOTIFY_ON = ['VERIFIED', 'REJECTED', 'EXCEPTION'];

export function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

export class TransitionError extends Error {
  constructor(from, to) {
    super(`Cannot move from ${from} to ${to}`);
    this.code = 'INVALID_TRANSITION';
    this.from = from;
    this.to = to;
  }
}

export function assertTransition(from, to) {
  if (!canTransition(from, to)) throw new TransitionError(from, to);
}

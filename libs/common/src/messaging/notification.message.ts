// Shared by every producer (auth, payment, ...) and apps/postoffice
// (consumer) so the queue name, event pattern, and payload shape can't drift
// independently between services. Postoffice has no REST API of its own —
// this queue is the only way another service reaches it.
export const POSTOFFICE_NOTIFICATION_QUEUE =
  'postoffice.notification_requested';
export const NOTIFICATION_REQUESTED_PATTERN = 'notification.requested';

export enum NotificationChannel {
  EMAIL = 'email',
  SMS = 'sms',
  PUSH = 'push',
}

export interface NotificationRequestedMessage {
  messageId: string;
  channel: NotificationChannel;
  // Email address, phone number (E.164), or — for push — the customer's user
  // id (devices are registered with the push provider under it), depending
  // on `channel`.
  recipient: string;
  // Named template key (e.g. 'otp-code', 'transaction-receipt') — postoffice
  // owns the copy/layout per channel, callers only supply the key and data.
  template: string;
  data: Record<string, string>;
  requestedAt: string; // ISO timestamp
}

// Push templates postoffice can render (title + body copy). Callers send the
// key and the raw data; postoffice owns the wording and number formatting.
export enum PushTemplate {
  // data: { amount, transactionId }
  MONEY_RECEIVED = 'push-money-received',
  PAYOUT_SUCCESSFUL = 'push-payout-successful',
  PAYOUT_FAILED = 'push-payout-failed',
  // Tier-upgrade review outcome (no data needed).
  // Staff-posted wallet adjustment. data: { amount, transactionId }
  ACCOUNT_CREDITED = 'push-account-credited',
  ACCOUNT_DEBITED = 'push-account-debited',
  // A deletion request was declined; the reason is in the email/app.
  DELETION_REJECTED = 'push-deletion-rejected',
  KYC_APPROVED = 'push-kyc-approved',
  KYC_REJECTED = 'push-kyc-rejected',
  // Someone has been guessing the customer's password/PIN until it locked.
  // data: { kind: 'password' | 'pin' }
  SECURITY_LOCKOUT = 'push-security-lockout',
  // Correct password entered on a device we haven't seen before.
  SECURITY_NEW_DEVICE = 'push-security-new-device',
  // Staff broadcast or engagement nudge. data: { title, body, screen? }
  BROADCAST = 'push-broadcast',
}

import type { TemplateMap } from '../../notifications/message-template.service';

export const VOUCHER_NOTIFICATION_TEMPLATES_KEY =
  'voucher_notification_templates';

export const DEFAULT_VOUCHER_TEMPLATES: TemplateMap = {
  voucher_activated: {
    title: 'NEXA Care Voucher Activated',
    emailBody:
      'Your NEXA Care voucher ({{voucherCode}}) has been activated! {{creditsAdded}} wash credits have been added to your account and are valid until {{expiresAt}}.',
    smsBody:
      'NEXA Care: Voucher {{voucherCode}} activated! {{creditsAdded}} wash credits added (valid until {{expiresAt}}).',
  },
  no_booking_after_activation: {
    title: 'Ready for Your First NEXA Care Wash?',
    emailBody:
      'Hi {{customerName}}, you have {{creditsRemaining}} NEXA Care wash credits waiting on your account (expires {{expiresAt}}). Book your first wash at your door today!',
    smsBody:
      'NEXA Care: You have {{creditsRemaining}} wash credits ready to use (expires {{expiresAt}}). Book your first wash in the NEXA app!',
  },
  day_before_wash_reminder: {
    title: 'Your NEXA Wash is Tomorrow',
    emailBody:
      'Reminder: your wash for {{vehicleSummary}} (Ref: {{bookingRef}}) is scheduled for tomorrow, {{bookingTime}}. Payment method: {{paymentSummary}}.',
    smsBody:
      'NEXA Reminder: Wash for {{vehicleSummary}} (Ref: {{bookingRef}}) is tomorrow at {{bookingTime}}. Payment: {{paymentSummary}}.',
  },
  after_wash_credits_remaining: {
    title: 'Wash Complete — Credits Remaining',
    emailBody:
      'Your wash (Ref: {{bookingRef}}) is complete! You have {{creditsRemaining}} NEXA Care wash credit(s) remaining on your account.',
    smsBody:
      'NEXA: Wash {{bookingRef}} complete! You have {{creditsRemaining}} NEXA Care credit(s) remaining.',
  },
  low_credits_reminder: {
    title: 'Only {{creditsRemaining}} NEXA Care Credit(s) Left',
    emailBody:
      'Hi {{customerName}}, you now have {{creditsRemaining}} NEXA Care wash credit(s) left. Once your credits finish, you can carry on booking seamlessly at our standard rate by card anytime.',
    smsBody:
      'NEXA Care: You have {{creditsRemaining}} credit(s) left. When they run out, you can carry on booking anytime at our standard card rate.',
  },
  expiry_reminder: {
    title: 'Your NEXA Care Credits Expire Soon',
    emailBody:
      'Reminder: you still have {{creditsRemaining}} NEXA Care wash credit(s) on voucher {{voucherCode}}, expiring on {{expiresAt}} ({{daysRemaining}} days left). Unused credits are lost after expiry, so book your next wash soon!',
    smsBody:
      'NEXA Care: {{creditsRemaining}} credit(s) on {{voucherCode}} expire on {{expiresAt}} ({{daysRemaining}} days left). Book soon so you do not lose them!',
  },
};

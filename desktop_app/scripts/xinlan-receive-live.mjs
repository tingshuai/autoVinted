// Uses the same metering, profile pause/restore, parser and Recorder prerequisites.
// Never imports a mailbox, triggers a site code request, registers or deletes anything.
process.env.XINLAN_QUOTA_MODE='receive-only';
process.env.XINLAN_QUOTA_TEST_MAIL_INDEX??='0';
await import('./xinlan-quota-live.mjs');

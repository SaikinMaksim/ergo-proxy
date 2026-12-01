// Only these suites use the shared browser adapter. Other *.test.mjs suites
// manipulate Happy DOM windows directly and run under the default npm test.
process.env.ERGO_PROXY_TEST_ENGINE = 'chromium';
await import('./attachments.test.mjs');
await import('./attachment-recovery.test.mjs');
await import('./export.test.mjs');
await import('./history-export.test.mjs');
await import('./project-and-plan.test.mjs');
await import('./review-file-transfer.test.mjs');
await import('./terminal-file-output.test.mjs');
await import('./usage.test.mjs');
await import('./chromium-workflows.mjs');

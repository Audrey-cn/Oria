import { test } from '@playwright/test';
import { exercisePublisherLifecycle } from './backend-driven-lifecycle-fixture';

test.describe.configure({ mode: 'serial' });

test('development publisher survives a thread-window lifecycle and cold restart', async () => {
  test.setTimeout(90_000);
  await exercisePublisherLifecycle();
});

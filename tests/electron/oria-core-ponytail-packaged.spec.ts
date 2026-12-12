import { test } from '@playwright/test';

import { verifyPonytailChat } from './oria-core-ponytail-chat';
import { packagedSkipReason, resolvePackagedExecutable } from './packaged-test-gate';

test('enforces Ponytail defaults and rules in packaged chat', async () => {
  test.skip(
    process.platform !== 'darwin' && !(process.platform === 'win32' && process.arch === 'arm64'),
    'Packaged Ponytail covers macOS and Windows ARM64.'
  );
  const executablePath = resolvePackagedExecutable();
  const skipReason = packagedSkipReason({ executablePath });
  test.skip(Boolean(skipReason), skipReason ?? 'Packaged Electron E2E is enabled.');
  await verifyPonytailChat(test.info(), executablePath);
});

import { test } from '@playwright/test';

import { verifyPonytailChat } from './oria-core-ponytail-chat';

test('loads the released Ponytail lite skill only when requested from chat', async () => {
  await verifyPonytailChat(test.info(), process.env.NEW_CC_PONYTAIL_E2E_EXECUTABLE);
});

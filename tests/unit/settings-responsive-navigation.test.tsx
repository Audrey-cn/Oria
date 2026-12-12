import { describe, expect, it } from 'vitest';

import { settingsPageWidthFor } from '../../src/widgets/settings-shell/model/presentation';

describe('Settings responsive presentation', () => {
  it('uses the same content width for every view class', () => {
    expect(settingsPageWidthFor('general')).toBe('normal');
    expect(settingsPageWidthFor('skills-plugins')).toBe('normal');
    expect(settingsPageWidthFor('models')).toBe('normal');
  });
});

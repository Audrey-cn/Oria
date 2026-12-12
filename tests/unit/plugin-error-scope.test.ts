import { describe, expect, it } from 'vitest';
import {
  updatePluginSourceError,
  type PluginSourceErrors,
} from '../../src/features/plugin-management/model/plugin-source-errors';

describe('plugin source error projection', () => {
  it('does not erase registry data when marketplace refresh fails', () => {
    const registryFailure = updatePluginSourceError({}, 'registry', 'Registry unavailable');
    const bothFailures = updatePluginSourceError(
      registryFailure,
      'marketplace',
      'Marketplace offline'
    );
    const marketplaceOnly = updatePluginSourceError(bothFailures, 'registry', '');

    expect(marketplaceOnly).toEqual({ marketplace: 'Marketplace offline' });
  });

  it('keeps runtime actions separate from source discovery', () => {
    const errors: PluginSourceErrors = updatePluginSourceError(
      { builtin: 'Builtin catalog unavailable' },
      'runtime',
      'Enable failed'
    );

    expect(errors).toEqual({
      builtin: 'Builtin catalog unavailable',
      runtime: 'Enable failed',
    });
  });
});

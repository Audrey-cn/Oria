import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function loadClassicLevel() {
  try {
    return require('./node_modules/classic-level');
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') throw error;
    return require('classic-level');
  }
}

export const { ClassicLevel } = loadClassicLevel();

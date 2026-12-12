const fs = require('node:fs');

// temp@0.9.4 records the exact files and directories it creates. It passes
// maxBusyTries to both cleanup variants, including during process exit.
function removalOptions(options) {
  return { recursive: true, force: true, maxRetries: options?.maxBusyTries ?? 0 };
}

function removePath(path, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = undefined;
  }
  fs.rm(path, removalOptions(options), callback);
}

removePath.sync = (path, options) => fs.rmSync(path, removalOptions(options));

module.exports = removePath;

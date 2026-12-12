import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { selectElectronSpecs, validateElectronTestSuites } from './electron-test-suites.mjs';

export function parseElectronTestArguments(args) {
  const request = {
    build: false,
    categories: [],
    packagedProfile: undefined,
    passthrough: [],
    validateOnly: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--') {
      request.passthrough = args.slice(index + 1);
      break;
    }
    if (argument === '--build') {
      request.build = true;
      continue;
    }
    if (argument === '--validate-only') {
      request.validateOnly = true;
      continue;
    }
    if (argument === '--category') {
      const category = args[index + 1];
      if (!category || category.startsWith('--')) {
        throw new Error('--category requires a value');
      }
      request.categories.push(category);
      index += 1;
      continue;
    }
    if (argument === '--profile') {
      const profile = args[index + 1];
      if (!profile || profile.startsWith('--')) {
        throw new Error('--profile requires a value');
      }
      request.packagedProfile = profile;
      index += 1;
      continue;
    }
    throw new Error(`Unknown Electron test runner argument: ${argument}`);
  }

  if (request.categories.length === 0) {
    throw new Error('At least one --category is required');
  }
  return request;
}

export function buildElectronTestRun(request) {
  const selectsPackaged = request.categories.includes('packaged');
  if (selectsPackaged && request.packagedProfile === undefined) {
    throw new Error('Packaged Electron selection requires --profile');
  }
  if (!selectsPackaged && request.packagedProfile !== undefined) {
    throw new Error('--profile is valid only with the packaged category');
  }
  const selectedFiles = selectElectronSpecs({
    categories: request.categories,
    packagedProfile: request.packagedProfile,
  });
  if (selectedFiles.length === 0) {
    throw new Error('Electron test selection is empty');
  }
  return {
    build: request.build,
    categories: request.categories,
    packagedProfile: request.packagedProfile,
    validateOnly: request.validateOnly,
    selectedFiles,
    playwrightArgs: [
      'playwright',
      'test',
      ...selectedFiles,
      '--config',
      'playwright.electron.config.ts',
      ...request.passthrough,
    ],
  };
}

function childStatus(result, command) {
  if (result.error) {
    console.error(`${command} failed to start: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

export function runElectronTests(args, dependencies = {}) {
  const cwd = dependencies.cwd ?? process.cwd();
  const spawn = dependencies.spawnSync ?? spawnSync;
  const discoveredFiles = readdirSync(`${cwd}/tests/electron`)
    .filter((file) => file.endsWith('.spec.ts'))
    .sort();
  const validation = validateElectronTestSuites({ discoveredFiles });
  if (!validation.ok) {
    for (const error of validation.errors) console.error(error);
    return 1;
  }

  const run = buildElectronTestRun(parseElectronTestArguments(args));
  console.log(
    JSON.stringify(
      {
        categories: run.categories,
        packagedProfile: run.packagedProfile,
        selectedFiles: run.selectedFiles,
      },
      null,
      2
    )
  );
  if (run.validateOnly) return 0;

  const options = { cwd, shell: false, stdio: 'inherit' };
  if (run.build) {
    const build = process.platform === 'win32'
      ? spawn('cmd.exe', ['/d', '/c', 'npm', 'run', 'build'], options)
      : spawn('npm', ['run', 'build'], options);
    const status = childStatus(build, 'npm run build');
    if (status !== 0) return status;
  }
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  return childStatus(spawn(process.execPath, [cli, ...run.playwrightArgs.slice(1)], options), 'Playwright');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    process.exitCode = runElectronTests(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

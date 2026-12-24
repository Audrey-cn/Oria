// Run npm run typecheck first. The verifier is the same module packaged in the desktop app.
import assert from 'node:assert/strict';
import { runAcceptance } from './rpe-preflight/acceptance.mjs';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import catalog from '../dist/electron/modules/rpe-workflow/component-catalog.js';

// The independent v3 channel still serves Beta.14. Never certify a
// desktop-v1 component using evidence from the legacy interpreter.
const {
  LEGACY_BUNDLE: BUNDLED,
  MAX_WHEEL,
  hash,
  newer,
  readCatalog,
  releaseURL,
  downloadComponent,
  version,
} = catalog;
const origin = 'https://api.github.com/repos/Audrey-cn/rpe-harness';
const destination = path.resolve('dist/rpe-channel');
const channelFile = 'runtime/rpe-wheels/channel-v3.json';
const channel = readCatalog(JSON.parse(readFileSync(channelFile, 'utf8')));
const [mode, requested = '', track, notesFile, proofDir] = process.argv.slice(2);
const request = async (endpoint) =>
  JSON.parse((await downloadComponent(origin + endpoint, 1024 * 1024)).toString('utf8'));
const proofName = (platform) => 'rpe-' + platform + '.json';
const artifactName = (v) => 'rpe_harness-' + v + '-py3-none-any.whl';
const output = (name, value) =>
  writeFileSync(path.join(destination, name), JSON.stringify(value, null, 2) + '\n');
const hasBuild = (v) =>
  channel.entries.some((item) => item.base === BUNDLED.sha256 && item.version === v);

async function discover() {
  const tagged = requested && requested !== 'latest';
  const info = await request(
    tagged ? '/releases/tags/v' + version.parse(requested) : '/releases/latest'
  );
  const v = version.parse(info.tag_name.slice(1));
  assert.equal(info.tag_name, 'v' + v);
  assert(!info.draft && (!tagged || v === requested));
  assert.equal(info.prerelease, v.includes('rc'));
  if (!newer(v, BUNDLED.version) || hasBuild(v)) {
    console.log('No new component for this Oria build. Upstream', v, '· bundled', BUNDLED.version);
    if (tagged) throw new Error('Not a new component release');
    return;
  }
  const asset = info.assets.find((item) => item.name === artifactName(v));
  assert(
    asset && asset.size <= MAX_WHEEL && asset.size > 0 && /^sha256:[a-f0-9]{64}$/.test(asset.digest)
  );
  const commit = await request('/commits/' + info.tag_name);
  assert.match(commit.sha, /^[a-f0-9]{40}$/);
  const metadata = {
    version: v,
    revision: commit.sha,
    sha256: asset.digest.slice(7),
    size: asset.size,
    base: BUNDLED.sha256,
  };
  assert.equal(asset.browser_download_url, releaseURL(metadata));
  return metadata;
}

assert(['discover', 'verify', 'sign'].includes(mode), 'Expected discover, verify or sign');
const metadata = await discover();
if (metadata) {
  console.log('Candidate', metadata);
  if (mode === 'discover' && process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, 'version=' + metadata.version + '\n');
  if (mode !== 'discover') {
    const bytes = await downloadComponent(releaseURL(metadata), metadata.size);
    assert.equal(bytes.length, metadata.size);
    assert.equal(hash(bytes), metadata.sha256);
    mkdirSync(destination, { recursive: true });
    const isolated = /^2\.5\.\d+(?:rc[1-9]\d*)?$/.test(metadata.version);
    assert(
      isolated || /^2\.4\./.test(metadata.version),
      'Review the database contract for this release line first'
    );
    const database = isolated ? 'isolated-v1' : 'bidirectional-v1';
    const continuous = isolated && newer(metadata.version, '2.5.0rc1');
    const test = continuous
      ? 'host-mcp-continuity-v1'
      : isolated
        ? 'host-mcp-isolated-v1'
        : 'host-mcp-roundtrip-v1';
    if (mode === 'verify') {
      assert(process.env.ORIA_VERIFY_RPE_PYTHON, 'Provide an isolated, pre-provisioned Python');
      const file = path.join(destination, artifactName(metadata.version));
      writeFileSync(file, bytes);
      // CI never has access to the signing key. The candidate runs only on disposable hosts.
      const env = {
        ...process.env,
        ORIA_RPE_CANDIDATE: file,
        ORIA_RPE_VERSION: metadata.version,
        ORIA_RPE_DATABASE: database,
        RPE_REVISION: metadata.revision,
      };
      runAcceptance('candidate', env);
      if (continuous)
        execFileSync(process.execPath, ['tools/rpe-preflight/continuity.mjs'], {
          env,
          stdio: 'inherit',
        });
      output(proofName(process.platform), {
        ...metadata,
        platform: process.platform,
        test,
      });
    } else {
      assert(
        !process.env.CI && requested === metadata.version && notesFile && proofDir,
        'Sign only on the release workstation after review'
      );
      assert(['verified', 'upstream', 'preview'].includes(track));
      const platforms =
        isolated || track === 'verified' ? ['darwin', 'linux', 'win32'] : [process.platform];
      for (const platform of platforms) {
        const report = JSON.parse(readFileSync(path.join(proofDir, proofName(platform)), 'utf8'));
        assert.deepEqual(report, { ...metadata, platform, test });
      }
      const notes = readFileSync(notesFile, 'utf8').trim();
      assert(notes.length > 0 && notes.length <= 2000);
      const entry = {
        ...metadata,
        track,
        notes,
        database,
        host: 'rpe.host/v1',
      };
      const payload = Buffer.from(
        JSON.stringify({
          schema: 1,
          sequence: channel.sequence + 1,
          entries: [entry, ...channel.entries],
        })
      );
      const keyFile =
        process.env.ORIA_RPE_SIGNING_KEY_FILE ||
        path.join(
          homedir(),
          'Library/Application Support/Oria-Release-Archive/rpe-component/channel-ed25519.pem'
        );
      const key = createPrivateKey(readFileSync(keyFile));
      assert.equal(key.asymmetricKeyType, 'ed25519');
      const signed = {
        payload: payload.toString('base64'),
        signature: sign(null, payload, key).toString('base64'),
      };
      readCatalog(signed);
      output('channel-v3.json', signed);
      output('rpe-' + metadata.version + '.oria-rpe', {
        catalog: signed,
        sha256: metadata.sha256,
        wheel: bytes.toString('base64'),
      });
      console.log(
        'Review',
        destination,
        'before publishing the channel and optional offline package.'
      );
    }
  }
}

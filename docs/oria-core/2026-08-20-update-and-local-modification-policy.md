# Oria Core updates and local modifications

Oria ships a pinned, customized build of Hermes Agent by Nous Research under
the MIT License. The [runtime manifest](../../runtime/engine-manifest.json)
records the upstream version and commit, source digests and Python artifact
checksums. The [upstream file manifest](../../runtime/engine-upstream-files.json)
and [patch manifest](../../runtime/engine-localizations.json) document what
Oria vendors and changes.

## Update the bundled engine

1. Review the upstream diff and tests for runtime behavior, storage, protocol
   and dependencies. Import the intended commit from a clean upstream checkout
   using the [runtime import tool](../../tools/import-oria-core-runtime.mjs).
2. Reconcile each Oria patch against upstream. Record its reason and verify
   the resulting behavior. Preserve upstream copyright and license notices.
   Record renames and protocol changes with the original upstream path.
   Check compatibility with the existing runtime before merging.
3. Validate the source manifest and locked Python environment. Prepare and
   verify Python on each target affected by the change.

   ```sh
   npm run oria-core:source:verify
   npm run verify:oria-core-lock
   npm run oria-core:python:verify
   ```

4. Run focused engine tests and the applicable desktop and packaging checks.
   Cover first launch, upgrades with existing state, reconnect and recovery,
   and the interfaces changed by the patch.

## Preserve user data

Application updates replace the bundled code and Python dependencies. The
Oria Core instance lives in the application data directory. Settings, profiles,
sessions, memory and user extensions persist across upgrades. Use the app's
backup and restore workflows and verify storage compatibility before a
release. Changes made directly to installed runtime files are replaced by
updates.

Submit engine patches through the repository with their provenance and tests.
Use the app's supported settings, profiles, skills and plugin interfaces for
instance-level configuration.

- [Architecture](../ARCHITECTURE.md)
- [Contribution checks](../../CONTRIBUTING.md)
- [macOS packaging](../packaging/macos.md)
- [Hermes Agent MIT license](../../runtime/oria-engine/LICENSE)

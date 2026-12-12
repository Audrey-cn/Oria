# Ponytail in Oria

Ponytail is available on demand. In the chat composer, enter `/ponytail <task>` to use lite or type `/ponytail lite <task>` explicitly. Ordinary chat turns do not activate this skill. The package is shipped with the application and requires no runtime download. The application publishes it to the active Hermes instance's default profile on gateway startup. An existing local skill is replaced only when its digest matches a superseded Oria release.

## Updating the release

1. Select an upstream commit and review the change to `skills/ponytail/SKILL.md` and the MIT notice. Keep the local opt-in, default-lite and interface/test-contract rules when applying upstream changes.
2. Update the commit and local revision in `SKILL.md` and `lock.json`. Record the SHA‑256 of the reviewed `SKILL.md` and put the superseded released digest in `replaces`. Keep earlier released digests in that list for users who skip a Oria version.
3. Run `npm run verify:ponytail`. Repeat the model-catalog bug from the pre-fix commit `f22ee4be` in an isolated worktree. Apply only the candidate product-code diff for independent validation, preserve the baseline test assertions, and run selector, catalog, catalog hook, chat hydration authority and new-conversation shell tests with the independent regression cases from [the historical fix](https://github.com/Audrey-cn/Oria/commit/484c29d21efde32cd3431c392b6d462e08816b0c).
4. Prepare the native Hermes Python payload for your platform, run `npm run build`, then run `npx playwright test -c playwright.electron.config.ts oria-core-ponytail.spec.ts`. Review the pinned package and test results together before shipping the Oria release.

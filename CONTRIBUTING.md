# Contributing to Oria

Oria is a local-first desktop workbench powered by Oria Core.
Keep each pull request focused on one reviewable outcome. Discuss changes to
runtime ownership, platform support, or product scope before a large implementation.
Report vulnerabilities through [SECURITY.md](SECURITY.md).

## Join in

已有相同场景时，直接在对应讨论补充结果。English and Chinese are welcome. Check for an active PR first. Leave out private paths, tokens, prompts and raw logs.

| What you can try | Where | What helps |
| --- | --- | --- |
| Write docs · 中文文档 | [#19](https://github.com/Audrey-cn/Oria/issues/19) | Follow setup on one platform and note the first missing step. 标出系统和第一处卡点。 |
| Test with a keyboard · 键盘操作 | [#21](https://github.com/Audrey-cn/Oria/issues/21) | Describe the focus order and the first control you cannot reach while creating a Bot. 记录焦点停在哪。 |
| Use Windows · 连接器 | [#20](https://github.com/Audrey-cn/Oria/issues/20) | Report which lifecycle checks ran, failed or stayed skipped. 区分失败与跳过。 |
| Try Companion · 手机连接 | [#22](https://github.com/Audrey-cn/Oria/issues/22) | Include Android and Oria versions and the last successful step. 隐去配对码和地址。 |
| Improve GitHub forms · 反馈表单 | [#18](https://github.com/Audrey-cn/Oria/issues/18) | Check the requested fields and root template location before starting. 先确认是否有人在做。 |

## Scope and architecture

- Oria Core is the shared local daemon for Workbench and Companion. It owns
  agent execution, profiles, sessions, memory, runtime approvals and routines.
  Keep these features on that authority and use the desktop views to present
  its state. [Architecture](docs/ARCHITECTURE.md)
- Electron main owns desktop lifecycle, OS integration and trusted IPC. Keep
  preload and main contracts synchronized. Validate renderer inputs and
  enforce window, session, workspace and execution-generation checks.
- The optional RPE Host owns workflow state, confirmation, execution and
  artifacts. Oria records links and receipts. Surface confirmation and
  execution status separately.
- Preserve workspace boundaries, explicit approvals, and diff review. SSH remote
  chat routing is deferred. Coordinate cross-track changes and respect any assigned
  file boundaries when working in parallel.
- Keep the English and Chinese READMEs aligned when user-visible scope changes.

## Settings and form design

Offer choices for information Oria already knows. Provide a clear default
when Oria can reliably infer one. Require typing only for information the
user needs to define.

- Show available choices for the active user and workspace by name. Store
  stable IDs internally. Use native file and folder pickers for local paths.
- Show what a default resolves to and distinguish following it from pinning
  a value. Preserve existing settings when a value is unavailable, masked,
  or missing from the latest list. Explain how to retry or change it.
- Keep manual input available for custom values. Picking a path fills the
  draft only. Respect separate permission and confirmation steps for reading
  credentials, connecting to a host, granting access, or installing software.
- During review, check the relevant defaults, selection, cancellation,
  custom input, saved values, and failure recovery in regression tests.

## Required checks before a PR

```bash
npm run quality:ci
npm run oria-core:source:verify
npm run verify:oss-hygiene
```

`quality:ci` includes lint, typecheck, build, tests, module boundaries, IPC,
safe-command, and response-policy checks. Also run focused regressions for the
changed behavior and Electron tests for desktop changes on the affected platforms.
Changes to the bundled engine must follow the [Oria Core update policy](docs/oria-core/2026-08-20-update-and-local-modification-policy.md),
including provenance/localization updates and source verification. Use isolated
test data; never commit credentials, private memory, or personal runtime state.

Include the problem, resulting behavior, verification commands and results,
untested paths, and relevant screenshots in the PR. Retain an automated code-review
record and obtain approval from a human senior reviewer. The baseline is zero
TypeScript/ESLint errors, no boundary violations, and passing applicable gates;
remove warnings or explain them. Repository administrators should require the
`quality:ci` check in branch protection; ordinary feature work must not bypass it.

Any new archive-extraction path must scan the central directory before extraction,
reject symlinks and unsupported special entries, and assert the extracted tree,
following `electron/modules/plugins/plugin-package-security.ts`.

## Contributor License Agreement (CLA) / 贡献者授权声明

By submitting a Pull Request, you affirm that you have the right to submit the
work, and you grant the project maintainer a perpetual, worldwide,
non-exclusive license to use, modify, sublicense, and distribute your
contribution under both **AGPL-3.0-only** and the project's commercial
dual-licensing terms (see the License section in [README.md](README.md)).

提交 Pull Request 即表示您确认有权提交该作品，并授予项目维护者永久的、全球范围的、非独占许可，
允许其依据 **AGPL-3.0-only** 及项目商业双许可条款使用、修改、再许可和分发您的贡献。

## Licensing and releases

By submitting a contribution, you agree to license your original contribution
under **AGPL-3.0-only**, as set out in [LICENSE](LICENSE), and confirm you have the
right to submit it. Third-party material keeps its applicable license: retain
copyright and permission notices, document provenance, and update
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) when needed. The bundled Hermes
Agent engine by Nous Research and the optional RPE-Harness integration retain
their MIT provenance.

Do not publish a release with unresolved provenance, signing, notarization,
release-host, or release-channel prerequisites. Local unsigned packaging is
verification evidence; it does not establish release readiness.

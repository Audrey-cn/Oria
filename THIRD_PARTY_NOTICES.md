# Third-Party Notices

Oria's original code is AGPL-3.0-only; third-party material retains its own
license and copyright notices. These focused notices cover the integrations and
bundled material listed below, not a complete dependency inventory. Preserve
component-level licenses and notices when redistributing dependencies, plugins,
skills, and runtime assets.

## Bundled Hermes runtime and prior permission-safety study

Oria includes a bundled, version-pinned distribution of the MIT-licensed
[NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) project, under `runtime/oria-engine`. The bundled pin is Hermes 0.22.7 at commit
`b200f5bc60e31588ba2cb60e288029c4a54ba5fa`; the authoritative pin and approved local
changes are recorded in [runtime/engine-manifest.json](runtime/engine-manifest.json),
[runtime/engine-upstream-files.json](runtime/engine-upstream-files.json), and
[runtime/engine-localizations.json](runtime/engine-localizations.json). The MIT
license is retained in [runtime/oria-engine/LICENSE](runtime/oria-engine/LICENSE)
and [runtime/licenses/THIRD_PARTY_HERMES_MIT.txt](runtime/licenses/THIRD_PARTY_HERMES_MIT.txt).
Oria also contains an earlier independent TypeScript adaptation of selected permission-safety
behavior informed by the same project. The following license applies to the bundled Hermes runtime
and studied upstream material and is reproduced in full.

MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Hermes window metadata adapter

`electron/modules/oria-engine/hyprland.ts` and
`electron/modules/oria-engine/window-below.ts` are focused TypeScript adaptations of
`runtime/oria-engine/apps/desktop/electron/hyprland.ts` and
`runtime/oria-engine/apps/desktop/electron/window-below.ts` at bundled Hermes commit
`fafbdd25ad0e81758df8d30ef34aceb1a8add647`. They remain covered by the Hermes MIT license
reproduced above.

## get-windows

Oria bundles [get-windows](https://github.com/sindresorhus/get-windows) version 10.0.0 by
Sindre Sorhus. It is MIT licensed; source:
https://github.com/sindresorhus/get-windows/tree/v10.0.0

MIT License

Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## RPE-Harness and its Python dependencies

[RPE-Harness](https://github.com/Audrey-cn/rpe-harness) 2.4.2 is MIT-licensed,
copyright 2026 Audrey-cn. Oria packages its Host and MCP server with the
bundled Python runtime. RPE owns its workflow ledger, approvals and artifacts.
Its license is reproduced below. The accompanying cloudpickle, openpyxl and
et_xmlfile distributions include their license notices in their respective
`.dist-info` directories. See `runtime/rpe-wheels/README.md` for provenance.

MIT License

Copyright (c) 2026 Audrey-cn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Other bundled MIT material

The following bundled components retain their own full MIT license files,
including their copyright and permission notices:

| Component                    | Provenance / location                                                                                                                                                          | Copyright           | License                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- | -------------------------------------------------------------------------- |
| Ponytail                     | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail), pinned at `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` in `resources/oria-core-skills/ponytail/lock.json` | 2026 DietrichGebert | [MIT](resources/oria-core-skills/ponytail/LICENSE)                         |
| Superpowers                  | Bundled plugin under `resources/plugins/builtin/superpowers/6.2.0`                                                                                                             | 2025 Jesse Vincent  | [MIT](resources/plugins/builtin/superpowers/6.2.0/LICENSE)                 |
| Hermes Bots upstream subtree | Bundled Hermes source under `runtime/oria-engine/apps/desktop/src/plugins/oria-core-bots`                                                                                      | 2026 Nous Research  | [MIT](runtime/oria-engine/apps/desktop/src/plugins/oria-core-bots/LICENSE) |

## Other component licenses

The bundled Excalidraw and GitHub Code Review skills identify Hermes Agent as author and declare MIT in their respective SKILL.md files. See the Hermes license above.

The bundled skills collection retains its [Apache-2.0 license](resources/plugins/builtin/skills-collection/1.0.0/skills/LICENSE.txt).
Nested runtime plugins and skills can carry additional component-level licenses
or notices; retain those files as well. The Hermes MIT notice does not replace
licenses attached to individual third-party assets.

# Offline RPE runtime

These universal Python wheels are build inputs. Oria installs the exact files
listed in [requirements.txt](requirements.txt) into a private staging Python
with index access, dependency builds, Python downloads and caches disabled.
The prepared runtime and packaged runtime checks require each import to come
from the selected interpreter's prefix. Runtime startup never runs uv or pip.

| Distribution      | Provenance                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| rpe-harness 2.3.2 | Local source revision `e8dd019fb16c43fe750ee9ac23054a6cf5650bdc`, built with the repository's slim wheel script and Hatchling 1.33.0 |
| cloudpickle 3.1.3 | Cached PyPI universal wheel contents, including BSD license                                                                                                               |
| openpyxl 3.1.5    | Cached PyPI universal wheel contents, including MIT license                                                                                                               |
| et_xmlfile 2.0.0  | Cached PyPI universal wheel contents, including LICENCE.rst and LICENCE.python                                                                                            |

The dependency wheels were re-zipped from the local uv cache in original
`RECORD` order. Each member's SHA-256 and size were checked against that
distribution's `RECORD` before writing. Their ZIP digests differ from the
original upstream archives. The lock records the hashes of the files here.

To update RPE, check out a reviewed clean revision and run
`npm run rpe:build-wheel -- --source /path/to/rpe-harness --python /path/to/python`
with the build backend available in uv's offline cache. Inspect the wheel in
`dist/rpe-wheels`, including the license and dependency metadata. Replace only
the reviewed artifacts and their pins. A dependency update may use original
upstream wheels after checking upstream SHA-256 digests and license files.
Prepare the target runtime again and run package verification. The delivery
test requires a successful execution and a readable, normalized JSON file.

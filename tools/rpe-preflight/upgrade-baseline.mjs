// Pinned release assets used only by the disposable installer rehearsal.
const digests = {
  '1.0.0-beta.12': {
    '.exe': 'ab64afea8a96335d28cb6655fb70bc347e61bb759b49ad9451b66ecba9bea848',
    '-arm64.zip': '499fb604dfac313677ec0cc181b257917012c7efcc90d9172624b803042b5c49',
    '-x64.zip': '377c67a694c9bfe090179ad466dda99217373e3242980a0b256125c6668d464d',
    '.AppImage': '8e1b80b214946c807833dcfc57a7c84f07063aa0d889ff859b6fbd4cbd211d3b',
  },
  '1.0.0-beta.14': {
    '.exe': '485eb00b07abe80a2a2f2a936edc3ec37321b0fd1b8b5d261c7d94b1def84f7b',
    '-arm64.zip': 'd8a7c252630aa169b925dea9b0c5c86f24a1a3835809ba7392fc4e3d6820295b',
    '-x64.zip': '35a35a5a207d8e42524c3dc733c2d701b3c1c53c294e2059ce65ff83075cf45b',
    '.AppImage': '013bdd44e40b528583e1d55c002630b1494d9c86118cda06eaa0abdd94feb2d1',
  },
  '1.0.0-beta.15': {
    '.exe': '08be57b8f118bffe49690744ca51b8e28b9148ab51e3953e8da452c0b1bd3865',
    '-arm64.zip': '880f82ef2010eb130a5d379782182dc93fdd9fedc0da93726eae9a111ac39dc0',
    '-x64.zip': '54279d7cb2e493b6308510f0ce9d34864af555e798b23a42ab66ecfe9b46e944',
    '.AppImage': '49b602274bb8d728330f5c5208652ee543dfcb32967957ea36f96dd49d75cade',
  },
  '1.0.0-beta.16': {
    '.exe': '584225ec9786fab8998a24d85328f25532d1482484d3e06eef77f0f97876db7b',
    '-arm64.zip': 'f04c415a0c9b73f1711e125b2d2f3011e48cedbec427e066f1e32579566e5c45',
    '-x64.zip': 'b5a749e4cf5f136a0ff5d37dd4f4a438d7011902c9078f2f6c61a9b6f6309b15',
    '.AppImage': 'dd19b1ae17a3a58f3fa332a3b12196e2efc420c35b38a377457374fb9e6b0289',
  },
};

export function upgradeBaseline({ legacy, beta15, beta16 = false, direct, platform }) {
  if ([legacy, beta15, beta16].filter(Boolean).length > 1)
    throw new Error('Select only one upgrade baseline.');
  const desktopV1 = beta15 || beta16;
  if (desktopV1 && direct) throw new Error('Desktop v1 requires an offline restore.');
  const previous = beta16
    ? '1.0.0-beta.16'
    : beta15
      ? '1.0.0-beta.15'
      : legacy
        ? '1.0.0-beta.12'
        : '1.0.0-beta.14';
  return {
    previous,
    checksums: digests[previous],
    schema: desktopV1 ? 1 : 0,
    rpe: desktopV1 ? '2.5.0' : '2.4.2',
    // Restore the original ledger before reopening it with the older build.
    offlineRestore: desktopV1 || (platform === 'win32' && !direct),
  };
}

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { OriaCoreMessagingSdkManager } from '../../electron/modules/oria-engine/messaging-sdk';
import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { resolveHostRuntimePython } from './helpers/oria-core-host-python';

const { hostPythonExecutable, hostRuntimeAvailable } = resolveHostRuntimePython();
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'oria-core-messaging-'));
  roots.push(root);
  const instance = resolveOriaCoreInstance({ userDataPath: root });
  const paths = {
    sourceRoot: path.resolve('runtime/oria-engine'),
    pythonExecutable: hostPythonExecutable!,
    workingDirectory: root,
    manifestPath: '',
  };
  const manager = new OriaCoreMessagingSdkManager({
    paths,
    instance,
    environment: {
      HOME: root,
      PYTHONPATH: '/hostile/private',
      PIP_INDEX_URL: 'https://secret@example.invalid',
    },
  });
  return { root, instance, paths, manager };
}

describe.skipIf(!hostRuntimeAvailable)('Hermes messaging SDK manager', () => {
  it('detects SDKs in the explicitly configured managed home', async () => {
    const { root, paths } = await fixture();
    const environment = { HOME: root, ORIA_ENGINE_HOME: path.join(root, 'chosen-home') };
    const instance = resolveOriaCoreInstance({
      userDataPath: path.join(root, 'desktop'),
      environment,
    });
    const manager = new OriaCoreMessagingSdkManager({ paths, environment, instance });
    expect((await manager.detect(['telegram'])).telegram.extraName).toBe('telegram');
  });

  it('does not spawn or install arbitrary plugin identifiers', async () => {
    const { manager } = await fixture();
    expect(await manager.detect(['third-party', '../escape'])).toEqual({
      'third-party': { ready: true, missingPackages: [], extraName: null },
      '../escape': { ready: true, missingPackages: [], extraName: null },
    });
    await expect(manager.install('../escape')).rejects.toThrow('Unsupported messaging platform');
  });

  it('imports trusted extras in a clean managed Python and reports distribution names for transitive failures', async () => {
    const { instance, manager } = await fixture();
    const extras = path.join(instance.home, 'runtime-extras');
    await mkdir(path.join(extras, 'slack_bolt'), { recursive: true });
    await writeFile(
      path.join(extras, 'slack_bolt', '__init__.py'),
      'raise RuntimeError("/private/SECRET transitive failure")'
    );
    const result = await manager.detect(['slack', 'wechat', 'qqbot']);
    expect(result.qqbot.extraName).toBe('messaging');
    expect(result.slack.ready).toBe(false);
    expect(result.slack.missingPackages).toContain('slack-bolt');
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(result.wechat.extraName).toBe('messaging');
    await writeFile(path.join(extras, 'slack_bolt', '__init__.py'), '');
    await writeFile(path.join(extras, 'slack_bolt', 'async_app.py'), '');
    await mkdir(path.join(extras, 'slack_bolt', 'adapter', 'socket_mode'), { recursive: true });
    await writeFile(path.join(extras, 'slack_bolt', 'adapter', '__init__.py'), '');
    await writeFile(path.join(extras, 'slack_bolt', 'adapter', 'socket_mode', '__init__.py'), '');
    await writeFile(
      path.join(extras, 'slack_bolt', 'adapter', 'socket_mode', 'async_handler.py'),
      ''
    );
    expect((await manager.detect(['slack'])).slack.missingPackages).not.toContain('slack-bolt');
  });

  it('rejects a symlink target without modifying the external directory', async () => {
    const { root, instance, manager } = await fixture();
    await mkdir(instance.home, { recursive: true });
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'sentinel'), 'keep');
    await symlink(outside, path.join(instance.home, 'runtime-extras'), 'dir');
    await expect(manager.install('slack')).rejects.toThrow('SDK installation failed');
    expect(await readFile(path.join(outside, 'sentinel'), 'utf8')).toBe('keep');
  });
});

function runHelper(code: string, ...args: string[]): string {
  const helper = path.resolve('runtime/oria-engine/oria_messaging_sdk.py');
  const result = spawnSync(
    hostPythonExecutable!,
    [
      '-I',
      '-B',
      '-c',
      `import runpy,sys,json\nsdk=runpy.run_path(sys.argv[1])\n${code}`,
      helper,
      ...args,
    ],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 }
  );
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

describe.skipIf(!hostRuntimeAvailable)('locked SDK helper', () => {
  it('resolves optional transitive dependencies with exact pins and reviewed wheel hashes', async () => {
    const requirements = runHelper(
      'print(sdk["build_requirements"](sys.argv[2], "discord"))',
      path.resolve('runtime/oria-engine')
    );
    expect(requirements).toContain('discord-py==2.7.1 --hash=sha256:');
    expect(requirements).not.toContain('pynacl==');
    expect(requirements).not.toContain('davey==');
    expect(requirements).toContain('audioop-lts==0.2.2 --hash=sha256:');
    expect(requirements).toContain('aiohttp==3.14.5 --hash=sha256:');
    expect(requirements).not.toContain('oria-engine');
    for (const line of requirements.split('\n'))
      expect(line).toMatch(/^[a-z0-9-]+==[\w.+!-]+(?: --hash=sha256:[0-9a-f]{64})+$/);
  });

  it('evaluates platform markers and refuses unpinned or wheel-less sources', async () => {
    const { root } = await fixture();
    await writeFile(
      path.join(root, 'pyproject.toml'),
      '[project]\nname="oria-core"\n[project.optional-dependencies]\ntelegram=["sample[webhooks]==1.0"]\n'
    );
    const hashA = 'a'.repeat(64),
      hashB = 'b'.repeat(64);
    await writeFile(
      path.join(root, 'uv.lock'),
      `version=1\n[[package]]\nname="oria-core"\nversion="0.0.0"\n[package.optional-dependencies]\ntelegram=[{name="sample",extra=["webhooks"]}]\n[[package]]\nname="sample"\nversion="1.0"\nsource={registry="https://pypi.org/simple"}\nwheels=[{hash="sha256:${hashA}"}]\n[package.optional-dependencies]\nwebhooks=[{name="windows-only",marker="sys_platform == 'win32'"}]\n[[package]]\nname="windows-only"\nversion="2.0"\nsource={registry="https://pypi.org/simple"}\nwheels=[{hash="sha256:${hashB}"}]\n`
    );
    const result = JSON.parse(
      runHelper(
        'env=sdk["default_environment"]()\nenv["sys_platform"]="darwin"\na=sdk["build_requirements"](sys.argv[2],"telegram",env)\nenv["sys_platform"]="win32"\nb=sdk["build_requirements"](sys.argv[2],"telegram",env)\nprint(json.dumps([a,b]))',
        root
      )
    );
    expect(result[0]).toBe(`sample==1.0 --hash=sha256:${hashA}\n`);
    expect(result[1]).toContain(`windows-only==2.0 --hash=sha256:${hashB}`);
    const noWheel = (await readFile(path.join(root, 'uv.lock'), 'utf8')).replace(
      `wheels=[{hash="sha256:${hashA}"}]`,
      'wheels=[]'
    );
    await writeFile(path.join(root, 'uv.lock'), noWheel);
    expect(
      runHelper(
        'try:\n sdk["build_requirements"](sys.argv[2],"telegram")\nexcept ValueError as error:\n print(str(error))',
        root
      )
    ).toBe('MISSING_WHEEL_HASH');
  });

  // Load the helper and its packaging dependency first, then model a runtime without bundled SDKs.
  // The real probe still inserts the managed overlay and validates staging in a fresh interpreter.
  const withoutBundledSdks = `import site\nsys.path = [entry for entry in sys.path if entry not in site.getsitepackages()]`;

  it('preserves existing extras when pip fails after writing to staging', async () => {
    const { instance } = await fixture();
    const target = path.join(instance.home, 'runtime-extras');
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'working.py'), 'working = True\n');
    const output = runHelper(
      `${withoutBundledSdks}\nfrom pathlib import Path\nhome=Path(sys.argv[2])\nfn=sdk["install"]\ndef fail(staging,requirements):\n (staging/"partial.py").write_text("partial")\n assert "--hash=sha256:" in requirements.read_text()\n raise RuntimeError("private network credential")\nfn.__globals__["run_pip"]=fail\ntry:\n fn(sys.argv[3],home,"telegram")\nexcept RuntimeError as error:\n assert str(error) == "private network credential"\nelse:\n raise AssertionError("pip failure was not exercised")\nprint(json.dumps(sorted(p.name for p in home.iterdir())))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    expect(JSON.parse(output)).toEqual(['.runtime-extras.lock', 'runtime-extras']);
    expect(await readFile(path.join(target, 'working.py'), 'utf8')).toBe('working = True\n');
    await expect(readFile(path.join(target, 'partial.py'))).rejects.toThrow();
  });

  it('publishes validated staging while preserving unrelated working extras', async () => {
    const { instance } = await fixture();
    const target = path.join(instance.home, 'runtime-extras');
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'working.py'), 'working = True\n');
    const output = runHelper(
      `${withoutBundledSdks}\nfrom pathlib import Path\nhome=Path(sys.argv[2])\nfn=sdk["install"]\ndef fake_pip(staging,requirements):\n package=staging/"telegram"\n package.mkdir()\n for name in ("__init__","ext","request"):\n  (package/(name+".py")).write_text("")\nfn.__globals__["run_pip"]=fake_pip\nprint(json.dumps(fn(sys.argv[3],home,"telegram")))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    expect(JSON.parse(output)).toEqual({
      telegram: { ready: true, missingPackages: [], extraName: 'telegram' },
    });
    expect(await readFile(path.join(target, 'working.py'), 'utf8')).toBe('working = True\n');
    expect(await readFile(path.join(target, 'telegram', '__init__.py'), 'utf8')).toBe('');
  });

  it('does not publish SDKs whose imports fail after installation', async () => {
    const { instance } = await fixture();
    const target = path.join(instance.home, 'runtime-extras');
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'working.py'), 'working = True\n');
    const output = runHelper(
      `${withoutBundledSdks}\nfrom pathlib import Path\nfn=sdk["install"]\ndef fake_pip(staging,requirements):\n (staging/"telegram.py").write_text('raise AttributeError("broken transitive dependency")')\nfn.__globals__["run_pip"]=fake_pip\ntry:\n fn(sys.argv[3],Path(sys.argv[2]),"telegram")\nexcept ValueError as error:\n print(str(error))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    expect(output).toBe('SDK_VALIDATION_FAILED');
    expect(await readFile(path.join(target, 'working.py'), 'utf8')).toBe('working = True\n');
    await expect(readFile(path.join(target, 'telegram.py'))).rejects.toThrow();
  });
});

it('deduplicates one platform and serializes different platforms across managers', async () => {
  const { paths, instance } = await fixture();
  const first = new OriaCoreMessagingSdkManager({ paths, instance });
  const second = new OriaCoreMessagingSdkManager({ paths, instance });
  const starts: string[] = [];
  const finishes: (() => void)[] = [];
  const run = async (_operation: string, ids: string[]) => {
    starts.push(ids[0]);
    await new Promise<void>((resolve) => finishes.push(resolve));
    return { [ids[0]]: { ready: true, missingPackages: [], extraName: ids[0] } };
  };
  Object.assign(first, { run });
  Object.assign(second, { run });
  const a = first.install('slack');
  const duplicate = second.install('slack');
  const b = second.install('telegram');
  expect(duplicate).toBe(a);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(starts).toEqual(['slack']);
  finishes.shift()!();
  await a;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(starts).toEqual(['slack', 'telegram']);
  finishes.shift()!();
  await expect(b).resolves.toMatchObject({ ready: true });
});

describe.skipIf(!hostRuntimeAvailable)('SDK installation isolation', () => {
  it('runs pip with only wheel hashes, no dependency resolution, and no inherited pip settings', () => {
    const output = runHelper(
      `from pathlib import Path\nimport os\nos.environ["PIP_EXTRA_INDEX_URL"]="https://private:secret@example.invalid"\nos.environ["PYTHONPATH"]="/foreign/packages"\ndef capture(args,**kwargs):\n print(json.dumps({"args":args,"env":{k:v for k,v in kwargs["env"].items() if k.startswith(("PIP_","PYTHON"))},"timeout":kwargs["timeout"]}))\nsdk["run_pip"].__globals__["subprocess"].run=capture\nsdk["run_pip"](Path("/managed/staging"),Path("/managed/requirements.txt"))`
    );
    const result = JSON.parse(output);
    expect(result.args.slice(1)).toEqual([
      '-I',
      '-B',
      '-m',
      'pip',
      '--isolated',
      '--disable-pip-version-check',
      'install',
      '--index-url',
      'https://pypi.org/simple',
      '--no-cache-dir',
      '--no-input',
      '--no-deps',
      '--require-hashes',
      '--only-binary=:all:',
      '--upgrade',
      '--target',
      '/managed/staging',
      '--requirement',
      '/managed/requirements.txt',
    ]);
    expect(Object.keys(result.env)).toEqual(['PIP_CONFIG_FILE']);
    expect(result.timeout).toBeLessThanOrEqual(480);
  });

  it('locks independent Python installers and merges their published packages', async () => {
    const { instance } = await fixture();
    await mkdir(instance.home, { recursive: true });
    const output = runHelper(
      `import subprocess\nchild = r'''import runpy,sys,time\nfrom pathlib import Path\nsdk=runpy.run_path(sys.argv[1])\nhome=Path(sys.argv[2])\nlabel=sys.argv[4]\nfn=sdk["install"]\ndef fake(staging,requirements):\n with (home/"events").open("a") as log: log.write(label+" start\\n")\n time.sleep(0.15)\n package=staging/"telegram"\n package.mkdir(exist_ok=True)\n for name in ("__init__","ext","request"):\n  (package/(name+".py")).write_text("")\n (staging/(label+".py")).write_text(label)\n with (home/"events").open("a") as log: log.write(label+" end\\n")\nfn.__globals__["run_pip"]=fake\nfn.__globals__["probe"]=lambda ids,extras:{ids[0]:{"ready":False,"missingPackages":["python-telegram-bot"],"extraName":"telegram"}}\nfn(sys.argv[3],home,"telegram")\n'''\nchildren=[subprocess.Popen([sys.executable,"-I","-B","-c",child,sys.argv[1],sys.argv[2],sys.argv[3],label],stdout=subprocess.PIPE,stderr=subprocess.PIPE) for label in ("one","two")]\nfor process in children:\n out,error=process.communicate(timeout=20)\n assert process.returncode==0,error.decode()\nfrom pathlib import Path\nhome=Path(sys.argv[2])\nprint(json.dumps({"events":(home/"events").read_text().splitlines(),"files":sorted(p.name for p in (home/"runtime-extras").iterdir())}))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    const result = JSON.parse(output);
    expect(result.events).toHaveLength(4);
    expect(result.events[0].split(' ')[1]).toBe('start');
    expect(result.events[1]).toBe(result.events[0].replace('start', 'end'));
    expect(result.events[3]).toBe(result.events[2].replace('start', 'end'));
    expect(result.files).toEqual(['one.py', 'telegram', 'two.py']);
  });
});

it.skipIf(!hostRuntimeAvailable)(
  'builds minimal DingTalk and Discord text SDK closures on every shipped target',
  () => {
    const output = runHelper(
      `targets=[("darwin","arm64","Darwin"),("darwin","x86_64","Darwin"),("linux","x86_64","Linux"),("win32","AMD64","Windows"),("win32","ARM64","Windows")]\nresult=[]\nfor platform,machine,system in targets:\n env=sdk["default_environment"]()\n env.update(sys_platform=platform,platform_machine=machine,platform_system=system)\n result.append([sdk["build_requirements"](sys.argv[2],"dingtalk",env),sdk["build_requirements"](sys.argv[2],"discord",env)])\nprint(json.dumps(result))`,
      path.resolve('runtime/oria-engine')
    );
    const result = JSON.parse(output) as string[][];
    expect(result).toHaveLength(5);
    for (const [dingtalk, discord] of result) {
      expect(dingtalk).toContain('dingtalk-stream==0.24.3 --hash=sha256:');
      expect(dingtalk).toContain('httpx==0.28.1 --hash=sha256:');
      expect(dingtalk).not.toContain('alibabacloud-');
      expect(discord).toContain('discord-py==2.7.1 --hash=sha256:');
      expect(discord).not.toContain('pynacl');
      expect(discord).not.toContain('davey');
    }
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'has compatible locked binary wheels for all seven minimal text SDK closures on all five targets',
  () => {
    const output = runHelper(
      `from packaging.tags import cpython_tags,compatible_tags,mac_platforms\nfrom packaging.utils import parse_wheel_filename\nfrom urllib.parse import urlparse\nfrom pathlib import Path\nwith open(Path(sys.argv[2])/"uv.lock","rb") as handle: lock=sdk["tomllib"].load(handle)\ntargets=[("darwin","arm64","Darwin",list(mac_platforms((11,0),"arm64"))),("darwin","x86_64","Darwin",list(mac_platforms((10,15),"x86_64"))),("linux","x86_64","Linux",["manylinux_2_17_x86_64","manylinux2014_x86_64","manylinux_2_28_x86_64"]),("win32","AMD64","Windows",["win_amd64"]),("win32","ARM64","Windows",["win_arm64"])]\nmissing=[]\nfor platform,machine,system,platforms in targets:\n env=sdk["default_environment"]()\n env.update(sys_platform=platform,platform_machine=machine,platform_system=system)\n tags=set(cpython_tags((3,14),abis=["cp314"],platforms=platforms))|set(compatible_tags((3,14),interpreter="cp314",platforms=platforms))\n for name in ("telegram","discord","slack","feishu","dingtalk","wecom","qqbot"):\n  requirements=sdk["build_requirements"](sys.argv[2],name,env)\n  for line in requirements.splitlines():\n   package_name,version=line.split(" ",1)[0].split("==")\n   package=next(p for p in lock["package"] if p["name"]==package_name and p["version"]==version)\n   if not any(parse_wheel_filename(Path(urlparse(w["url"]).path).name)[3]&tags for w in package.get("wheels",[])):\n    missing.append([platform,machine,name,package_name])\nprint(json.dumps(missing))`,
      path.resolve('runtime/oria-engine')
    );
    expect(JSON.parse(output)).toEqual([]);
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'rejects a symlink home before scratch environment creation can write outside it',
  async () => {
    const { root, instance, manager } = await fixture();
    const outside = path.join(root, 'outside-home');
    await mkdir(outside);
    await symlink(outside, instance.home, 'dir');
    await expect(manager.install('slack')).rejects.toThrow('SDK installation failed');
    await expect(readFile(path.join(outside, 'cache', 'scratch'))).rejects.toThrow();
    const output = runHelper(
      'from pathlib import Path\nprint(json.dumps([p.name for p in Path(sys.argv[2]).iterdir()]))',
      outside
    );
    expect(JSON.parse(output)).toEqual([]);
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'keeps an authorized recovered instance SDK overlay scoped to its own home',
  async () => {
    const { paths, instance } = await fixture();
    const home = path.join(
      instance.userDataPath,
      'hermes-recovered-12345678-1234-4123-8123-123456789abc'
    );
    const recovered = {
      ...instance,
      home,
      scratchDir: path.join(home, 'cache', 'scratch'),
      logDir: path.join(home, 'logs'),
    };
    const manager = new OriaCoreMessagingSdkManager({ paths, instance: recovered });
    expect((await manager.detect(['telegram'])).telegram.extraName).toBe('telegram');
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'initializes the Windows lock byte only after the contended range is acquired',
  async () => {
    const { instance } = await fixture();
    await mkdir(instance.home, { recursive: true });
    const output = runHelper(
      `import os as real_os\nfrom pathlib import Path\nfrom types import SimpleNamespace\nstate={"attempts":0,"locked":False,"writes":0}\ndef locking(descriptor,mode,length):\n state["attempts"]+=1\n assert real_os.fstat(descriptor).st_size==0\n if state["attempts"]==1:\n  raise OSError("contended byte range")\n state["locked"]=True\nclass WindowsOs:\n name="nt"\n def __getattr__(self,key): return getattr(real_os,key)\n def write(self,descriptor,data):\n  if not state["locked"]: raise PermissionError("range already locked by another process")\n  state["writes"]+=1\n  return real_os.write(descriptor,data)\nfn=sdk["installation_lock"]\nfn.__wrapped__.__globals__["os"]=WindowsOs()\nsys.modules["msvcrt"]=SimpleNamespace(LK_NBLCK=2,locking=locking)\nwith fn(Path(sys.argv[2])):\n pass\nprint(json.dumps(state))`,
      instance.home
    );
    expect(JSON.parse(output)).toEqual({ attempts: 2, locked: true, writes: 1 });
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'repairs callback XML without reinstalling healthy exact-pinned bundled crypto',
  async () => {
    const { instance } = await fixture();
    await mkdir(instance.home, { recursive: true });
    const output = runHelper(
      `from pathlib import Path\nfn=sdk["install"]\ng=fn.__globals__\ng["probe"]=lambda ids,extras:{ids[0]:{"ready":False,"missingPackages":["defusedxml"],"extraName":"wecom"}}\nimport importlib.metadata\noriginal_version=importlib.metadata.version\nimportlib.metadata.version=lambda name:"50.0.2" if name=="cryptography" else "0.0.0"\ncaptured=[]\ndef capture(staging,requirements):\n captured.append(requirements.read_text())\n raise RuntimeError("offline test boundary")\ng["run_pip"]=capture\ntry:\n fn(sys.argv[3],Path(sys.argv[2]),"wecom_callback")\nexcept RuntimeError:\n pass\nprint(json.dumps(captured))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    const plans = JSON.parse(output) as string[];
    expect(plans).toHaveLength(1);
    expect(plans[0]).toContain('defusedxml==0.7.1 --hash=sha256:');
    expect(plans[0]).not.toContain('cryptography==');
    expect(plans[0]).toContain('cffi==2.1.1 --hash=sha256:');
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'keeps broken or mismatched crypto in the exact hash-locked repair plan',
  async () => {
    const { instance } = await fixture();
    await mkdir(instance.home, { recursive: true });
    const output = runHelper(
      `from pathlib import Path\nimport importlib.metadata\nfn=sdk["install"]\ng=fn.__globals__\nplans=[]\ndef capture(staging,requirements):\n plans.append(requirements.read_text())\n raise RuntimeError("offline test boundary")\ng["run_pip"]=capture\nfor missing,version in [(["defusedxml","cryptography"],"50.0.2"),(["defusedxml"],"49.0.0"),(["defusedxml"],None)]:\n g["probe"]=lambda ids,extras:{ids[0]:{"ready":False,"missingPackages":missing,"extraName":"wecom"}}\n def installed_version(name):\n  if name=="cryptography" and version is not None: return version\n  raise importlib.metadata.PackageNotFoundError(name)\n importlib.metadata.version=installed_version\n try:\n  fn(sys.argv[3],Path(sys.argv[2]),"wecom_callback")\n except RuntimeError:\n  pass\nprint(json.dumps(plans))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    const plans = JSON.parse(output) as string[];
    expect(plans).toHaveLength(3);
    for (const plan of plans) expect(plan).toContain('cryptography==50.0.2 --hash=sha256:');
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'returns immediately when all platform SDK imports already work',
  async () => {
    const { instance } = await fixture();
    await mkdir(instance.home, { recursive: true });
    const output = runHelper(
      `from pathlib import Path\nfn=sdk["install"]\ng=fn.__globals__\ng["probe"]=lambda ids,extras:{ids[0]:{"ready":True,"missingPackages":[],"extraName":"wecom"}}\ndef forbidden(*args): raise RuntimeError("must not build or install an already healthy platform")\ng["build_requirements"]=forbidden\ng["run_pip"]=forbidden\nprint(json.dumps(fn(sys.argv[3],Path(sys.argv[2]),"wecom_callback")))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    expect(JSON.parse(output)).toEqual({
      wecom_callback: { ready: true, missingPackages: [], extraName: 'wecom' },
    });
  }
);

it.skipIf(!hostRuntimeAvailable)(
  'uses real managed crypto import and distribution metadata when planning callback repair',
  async () => {
    const { instance } = await fixture();
    const extras = path.join(instance.home, 'runtime-extras');
    await mkdir(path.join(extras, 'defusedxml'), { recursive: true });
    await writeFile(
      path.join(extras, 'defusedxml', '__init__.py'),
      'raise RuntimeError("XML SDK needs repair")'
    );
    const output = runHelper(
      `from pathlib import Path\nfn=sdk["install"]\ng=fn.__globals__\ninitial=g["probe"](["wecom_callback"],Path(sys.argv[2])/"runtime-extras")\nassert "cryptography" not in initial["wecom_callback"]["missingPackages"]\ncaptured=[]\ndef capture(staging,requirements):\n captured.append(requirements.read_text())\n raise RuntimeError("offline test boundary")\ng["run_pip"]=capture\ntry:\n fn(sys.argv[3],Path(sys.argv[2]),"wecom_callback")\nexcept RuntimeError:\n pass\nprint(json.dumps(captured))`,
      instance.home,
      path.resolve('runtime/oria-engine')
    );
    const plans = JSON.parse(output) as string[];
    expect(plans).toHaveLength(1);
    expect(plans[0]).toContain('defusedxml==0.7.1 --hash=sha256:');
    expect(plans[0]).not.toContain('cryptography==');
  }
);

"""Probe a disposable fresh upgrade without printing paths or diagnostic contents."""
from pathlib import Path
import io, json, os, sys, tempfile

core = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(core))
base = Path('electron/modules/oria-engine')
history = (base / 'history-import.py').read_bytes().decode('utf-8')
upgrade = (base / 'instance-upgrade.py').read_text(encoding='utf-8')
entry = "if __name__ == '__main__':\n    main()"
print('History entry matches:', entry in history, 'CRLF:', '\r\n' in history)
assert entry in history
root = Path(tempfile.mkdtemp(prefix='oria-core-packaged-')).resolve()
home = root / 'oria-core'
home.mkdir()
(home / '.oria-initialized.json').write_text('{"mode":"fresh","formatVersion":1}')
options = dict(sourceHome=str(home), controlDir=str(root / 'oria-core-control'),
               backupDir=str(root / 'oria-core-backups'), snapshotAttempts=3,
               maxSourceBytes=10*1024**3, backupCapBytes=20*1024**3,
               identity=dict(version='test', commit='test', appVersion='test'))
os.environ['ORIA_CORE_HOME'] = str(root / '.history-launch' / 'oria-core')
os.chdir(core)
exceptions = []
def trace(frame, event, arg):
    if frame.f_code.co_filename != '<upgrade>':
        return None
    if event == 'exception':
        exceptions.append((frame.f_code.co_name, frame.f_lineno, arg[0].__name__, getattr(arg[1], 'winerror', None)))
    return trace
sys.stdin = io.StringIO(json.dumps(options))
result = io.StringIO()
original = sys.stdout
try:
    sys.stdout = result
    sys.settrace(trace)
    exec(compile(history.replace(entry, '') + upgrade, '<upgrade>', 'exec'), {'__name__':'__main__'})
finally:
    sys.settrace(None)
    sys.stdout = original
    print('Worker frames:', exceptions[-12:])
report = json.loads(result.getvalue())
print('Upgrade:', report.get('ok'), report.get('code'))
assert report.get('ok')

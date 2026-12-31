// 프로세스 CPU 시간·메모리. 세션 샌드박스 안에서는 setuid 인 ps 를 못 쓰므로 libproc 을 python3 ctypes 로 부른다.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const SCRIPT = `
import ctypes, json, sys
lib = ctypes.CDLL('/usr/lib/libproc.dylib')
class Bsd(ctypes.Structure):
    _fields_ = [('flags', ctypes.c_uint32), ('status', ctypes.c_uint32), ('xstatus', ctypes.c_uint32), ('pid', ctypes.c_uint32), ('ppid', ctypes.c_uint32), ('rest', ctypes.c_byte * 116)]
class Usage(ctypes.Structure):
    _fields_ = [('uuid', ctypes.c_uint8 * 16), ('user', ctypes.c_uint64), ('system', ctypes.c_uint64), ('pkg_wk', ctypes.c_uint64), ('intr_wk', ctypes.c_uint64), ('pageins', ctypes.c_uint64), ('wired', ctypes.c_uint64), ('rss', ctypes.c_uint64), ('footprint', ctypes.c_uint64), ('start', ctypes.c_uint64), ('exit', ctypes.c_uint64)]
class Timebase(ctypes.Structure):
    _fields_ = [('numer', ctypes.c_uint32), ('denom', ctypes.c_uint32)]
libc = ctypes.CDLL(None); libc.mach_absolute_time.restype = ctypes.c_uint64
tb = Timebase(); libc.mach_timebase_info(ctypes.byref(tb))
def ppid(pid):
    b = Bsd()
    return b.ppid if lib.proc_pidinfo(pid, 3, ctypes.c_uint64(0), ctypes.byref(b), ctypes.sizeof(b)) > 0 else None
if sys.argv[1] == 'tree':
    n = lib.proc_listallpids(None, 0); a = (ctypes.c_int * (n + 100))(); n = lib.proc_listallpids(a, ctypes.sizeof(a))
    print(json.dumps([[p, ppid(p)] for p in a[:n] if p > 0]))
else:
    out = {}
    for pid in map(int, sys.argv[2:]):
        u = Usage()
        if lib.proc_pid_rusage(pid, 0, ctypes.byref(u)) == 0:
            out[pid] = {'cpuMs': (u.user + u.system) * tb.numer / tb.denom / 1e6, 'rssMB': u.rss / 1048576, 'footprintMB': u.footprint / 1048576, 'started': u.start, 'ageMs': (libc.mach_absolute_time() - u.start) * tb.numer / tb.denom / 1e6}
    print(json.dumps(out))
`;

const python = (...args) => JSON.parse(execFileSync("/usr/bin/env", ["python3", "-c", SCRIPT, ...args.map(String)], { encoding: "utf8", maxBuffer: 8 << 20 }));

export function childrenOf(pid, deep = false) {
  const rows = python("tree");
  const direct = rows.filter(([, parent]) => parent === pid).map(([id]) => id);
  if (!deep) return direct;
  const all = [];
  const visit = (id) => rows.filter(([, parent]) => parent === id).forEach(([child]) => (all.push(child), visit(child)));
  visit(pid);
  return all;
}

/** pid → { cpuMs, rssMB, footprintMB, started, ageMs(뜬 뒤 지난 시간) }. 끝난 프로세스는 빠진다. */
export const usage = (pids) => python("usage", ...pids);

/** 번호와 시작 시각을 함께 적는다. 번호가 다른 프로그램에 다시 쓰인 뒤에 그 프로그램을 끄지 않기 위해서다. */
export const savePid = (file, pid) => writeFileSync(file, `${pid} ${usage([pid])[pid]?.started}`);

/** 적어 둔 바로 그 프로세스가 아직 살아 있으면 pid, 아니면 null. */
export function savedPid(file) {
  if (!existsSync(file)) return null;
  const [pid, started] = readFileSync(file, "utf8").split(" ").map(Number);
  return started && usage([pid])[pid]?.started === started ? pid : null;
}

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

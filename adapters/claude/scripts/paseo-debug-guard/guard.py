"""Windows 에서 Paseo 앱이 늘 디버깅 포트(9333)를 열고 뜨게 한다. Paseo 플러그인 ab-browser 의 네이티브 탭이 이 포트를 쓴다.

  guard.py          계속 돌며 지킨다(작업 스케줄러가 1분마다 불러, 죽었을 때만 새로 뜬다)
  guard.py once     한 번만 보고 끝난다
  guard.py stop     돌고 있는 가드를 끝낸다. 작업 스케줄러의 작업을 지워도 도는 가드는 남는다

1. 사용자 환경 변수 PASEO_ELECTRON_FLAGS 에 포트가 없으면 넣는다. 앱은 켜질 때 이것을 읽는다.
2. 앱이 띄운 프로세스는 포트의 소켓까지 물려받는다. 그것이 앱보다 오래 살면(agent-browser 등) 포트가 계속 차 있어 다음 앱이 열지 못한다.
   포트를 연 프로세스가 이미 죽었으면 남이 든 그 소켓 핸들만 닫는다. 든 프로세스는 끄지 않는다.
3. 그래도 방금 켠 앱이 포트를 열지 못했으면 앱을 닫고 다시 연다. 오래 떠 있던 앱은 쓰는 중으로 보고 기록만 남긴다.
"""
import ctypes
import os
import subprocess
import sys
import threading
import time
import winreg
from ctypes import wintypes

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../paseo-auto-update"))
import windows_app  # noqa: E402

# 시험은 이 컴퓨터의 진짜 포트와 환경 변수 대신 제가 만든 것을 본다.
PORT = int(os.environ.get("PASEO_DEBUG_PORT") or 9333)
ENVIRONMENT = os.environ.get("PASEO_ENVIRONMENT_KEY") or "Environment"
FLAG = f"--remote-debugging-port={PORT}"
ORIGIN = "--remote-allow-origins=paseo://app"
EVERY_SEC = 5
# 켜진 뒤 이만큼은 포트가 열리기를 기다린다.
STARTING_SEC = 10
# 이보다 오래 떠 있던 앱은 건드리지 않는다.
YOUNG_SEC = 60
# 포트가 한 번 열릴 때까지 다시 여는 횟수. 넘으면 더 닫지 않는다(무한 재시작 방지).
MAX_REOPENS = 3
# 풀지 못한 포트는 이만큼 뒤에 다시 본다.
RETRY_SEC = 600
LOOPBACK = bytes([127, 0, 0, 1])

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
ntdll = ctypes.WinDLL("ntdll")
ws2_32 = ctypes.WinDLL("ws2_32")
iphlpapi = ctypes.WinDLL("iphlpapi")
HANDLE, DWORD = wintypes.HANDLE, wintypes.DWORD
kernel32.OpenProcess.restype = kernel32.GetCurrentProcess.restype = kernel32.CreateMutexW.restype = kernel32.CreateEventW.restype = HANDLE
kernel32.OpenProcess.argtypes = [DWORD, wintypes.BOOL, DWORD]
kernel32.CloseHandle.argtypes = kernel32.SetEvent.argtypes = [HANDLE]
kernel32.WaitForSingleObject.argtypes = [HANDLE, DWORD]
kernel32.GetProcessTimes.argtypes = [HANDLE] + [ctypes.POINTER(ctypes.c_uint64)] * 4
kernel32.DuplicateHandle.argtypes = [HANDLE, HANDLE, HANDLE, ctypes.POINTER(HANDLE), DWORD, wintypes.BOOL, DWORD]
ntdll.NtQueryInformationProcess.argtypes = [HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.ULONG, ctypes.c_void_p]
ntdll.NtQueryInformationProcess.restype = ctypes.c_uint32
ntdll.NtQueryObject.argtypes = [HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.ULONG, ctypes.c_void_p]
ws2_32.getsockname.argtypes = [ctypes.c_size_t, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
ws2_32.getsockopt.argtypes = [ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
ws2_32.WSAStartup(0x202, ctypes.create_string_buffer(512))


class HandleEntry(ctypes.Structure):  # PROCESS_HANDLE_TABLE_ENTRY_INFO
    _fields_ = [("handle", ctypes.c_size_t), ("handles", ctypes.c_size_t), ("pointers", ctypes.c_size_t), ("access", DWORD), ("type", DWORD), ("attributes", DWORD), ("reserved", DWORD)]


def log(text):
    print(time.strftime("%F %T"), text, flush=True)


def age(pid):
    """켜진 뒤 지난 초. 이미 끝났으면 None."""
    process = kernel32.OpenProcess(0x101000, False, pid)  # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    if not process:
        return None if ctypes.get_last_error() == 87 else float("inf")  # 87: 그런 번호가 없음. 그 밖은 권한이 없어 못 연 것
    times = [ctypes.c_uint64() for _ in range(4)]
    kernel32.GetProcessTimes(process, *map(ctypes.byref, times))
    ended = kernel32.WaitForSingleObject(process, 0) == 0
    kernel32.CloseHandle(process)
    return None if ended else time.time() - (times[0].value / 1e7 - 11644473600)


def port_owner():
    """127.0.0.1 의 포트를 연 것으로 적힌 프로세스 번호. 열려 있지 않으면 None."""
    size = DWORD(0)
    iphlpapi.GetExtendedTcpTable(None, ctypes.byref(size), False, 2, 3, 0)  # AF_INET, TCP_TABLE_OWNER_PID_LISTENER
    size.value += 4096
    table = (DWORD * (size.value // 4))()
    if iphlpapi.GetExtendedTcpTable(table, ctypes.byref(size), False, 2, 3, 0):
        raise OSError("TCP 표를 읽지 못했습니다")
    for i in range(table[0]):
        _, address, port, _, _, pid = table[1 + i * 6 : 7 + i * 6]
        if address.to_bytes(4, "little") == LOOPBACK and int.from_bytes((port & 0xFFFF).to_bytes(2, "little"), "big") == PORT:
            return pid
    return None


def left_behind():
    """포트를 연 프로세스가 죽었는데 포트가 남아 있으면 그 번호. 아니면 None."""
    owner = port_owner()
    return owner if owner is not None and age(owner) is None else None


def is_socket(handle):
    """파이프에 소켓 함수를 부르면 답이 없어 다른 소켓 조회까지 막힌다. 이름을 먼저 보고, 이름조차 답이 없는 파이프는 버린다."""
    found = []

    def ask():
        name = ctypes.create_string_buffer(2048)
        if ntdll.NtQueryObject(handle, 1, name, 2048, None) == 0:  # ObjectNameInformation
            found.append(name.raw[16 : 16 + int.from_bytes(name.raw[:2], "little")].decode("utf-16le", "replace"))

    worker = threading.Thread(target=ask, daemon=True)
    worker.start()
    worker.join(0.2)
    return bool(found) and found[0].startswith("\\Device\\Afd")


def listens(sock):
    """127.0.0.1 의 우리 포트를 여는 소켓인가. 같은 포트로 이어진 연결이나 다른 주소(::1 등)의 것은 아니다."""
    address, size = ctypes.create_string_buffer(64), ctypes.c_int(64)
    if ws2_32.getsockname(sock, address, ctypes.byref(size)):
        return False
    if address.raw[:8] != (2).to_bytes(2, "little") + PORT.to_bytes(2, "big") + LOOPBACK:  # AF_INET
        return False
    accepting, size = ctypes.c_int(), ctypes.c_int(4)
    return ws2_32.getsockopt(sock, 0xFFFF, 2, ctypes.byref(accepting), ctypes.byref(size)) == 0 and accepting.value == 1  # SO_ACCEPTCONN


def drop(pid):
    """pid 가 든 우리 포트의 소켓 핸들을 닫는다. 닫은 것이 있으면 True."""
    process = kernel32.OpenProcess(0x0440, False, pid)  # PROCESS_DUP_HANDLE | PROCESS_QUERY_INFORMATION
    if not process:
        return False
    size = 1 << 18
    while True:
        table = ctypes.create_string_buffer(size)
        status = ntdll.NtQueryInformationProcess(process, 51, table, size, None)  # ProcessHandleInformation
        if status != 0xC0000004:  # STATUS_INFO_LENGTH_MISMATCH
            break
        size *= 2
    count = 0 if status else ctypes.c_size_t.from_buffer(table).value
    me, closed = kernel32.GetCurrentProcess(), False
    for entry in (HandleEntry * count).from_buffer(table, 16) if count else ():
        if entry.access != 0x16019F:  # 소켓은 늘 이 권한으로 열린다
            continue
        copy = HANDLE()
        if not kernel32.DuplicateHandle(process, entry.handle, me, ctypes.byref(copy), 0, False, 2):  # DUPLICATE_SAME_ACCESS
            continue
        # 복사본은 이 프로세스가 끝날 때 닫힌다. Winsock 이 핸들 번호마다 주소를 기억해, 닫은 번호가 다시 쓰이면 옛 주소를 답한다.
        if is_socket(copy) and listens(copy.value) and left_behind() is not None and kernel32.DuplicateHandle(process, entry.handle, None, None, 0, False, 1):  # DUPLICATE_CLOSE_SOURCE
            closed = True
    kernel32.CloseHandle(process)
    return closed


def drop_all():
    """물려받은 소켓을 모두 닫고, 들고 있던 프로세스를 적는다."""
    pids, size = (DWORD * 65536)(), DWORD()
    kernel32.K32EnumProcesses(pids, ctypes.sizeof(pids), ctypes.byref(size))
    print(", ".join(f"{os.path.basename(windows_app.image(pid))}({pid})" for pid in pids[: size.value // 4] if pid not in (0, 4, os.getpid()) and drop(pid)), flush=True)
    os._exit(0)  # 답이 없는 파이프를 기다리는 스레드가 남아 있을 수 있다


def release():
    """포트를 연 프로세스가 죽었는데 포트가 남았으면, 물려받은 소켓을 모두 닫는다."""
    owner = left_behind()
    if owner is None or time.time() < retry_at.get(owner, 0):
        return
    done = subprocess.run([sys.executable, "-X", "utf8", __file__, "drop"], capture_output=True, encoding="utf-8", timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
    held = done.stdout.strip() or f"찾지 못함 {done.stderr.strip()[-200:]}".strip()
    state = "포트가 비었음"
    if left_behind() is not None:
        state = "포트가 아직 차 있음"
        retry_at[owner] = time.time() + RETRY_SEC
    note(f"끝난 앱({owner})의 포트 {PORT} 를 물려받은 프로세스: {held}. 소켓을 닫음, {state}")


retry_at = {}
noted = set()


def note(text):
    """5초마다 같은 줄을 남기지 않는다."""
    if text not in noted:
        noted.add(text)
        log(text)


def set_flags():
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, ENVIRONMENT, 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
        try:
            flags = winreg.QueryValueEx(key, "PASEO_ELECTRON_FLAGS")[0].split()
        except FileNotFoundError:
            flags = []
        if FLAG in flags:
            return
        flags = [flag for flag in flags if not flag.startswith("--remote-debugging-port")] + [FLAG]
        if not any(flag.startswith("--remote-allow-origins") for flag in flags):
            flags.append(ORIGIN)
        winreg.SetValueEx(key, "PASEO_ELECTRON_FLAGS", 0, winreg.REG_SZ, " ".join(flags))
    # 탐색기가 바뀐 값을 읽어야 시작 메뉴로 연 앱이 받는다.
    windows_app.user32.SendMessageTimeoutW(0xFFFF, 0x001A, 0, ctypes.c_wchar_p("Environment"), 2, 5000, None)  # WM_SETTINGCHANGE
    log(f"사용자 환경 변수 PASEO_ELECTRON_FLAGS 에 포트를 넣음: {' '.join(flags)}")


def reopen(pid):
    """방금 켠 앱을 닫고 다시 연다."""
    _, _, exe = windows_app.installed()
    log(f"포트 없이 열린 Paseo(pid {pid}): 닫고 다시 엶")
    for window, owner in windows_app.windows().items():
        if owner == pid:
            windows_app.user32.PostMessageW(window, 0x0010, 0, 0)  # WM_CLOSE
    for _ in range(120):
        if age(pid) is None:
            break
        time.sleep(0.5)
    else:
        return log("Paseo 가 1분 안에 닫히지 않아 그대로 둠")
    release()
    # 앱은 닫힐 때 내려받아 둔 업데이트를 설치한다. 파일을 바꾸는 중에 열지 않는다.
    time.sleep(3)
    for _ in range(160):
        if not windows_app.installing():
            break
        time.sleep(3)
    else:
        return log("업데이트 설치가 8분 안에 끝나지 않아 앱을 열지 않음")
    # 탐색기가 열게 해 이 작업의 환경 변수를 물려주지 않는다.
    subprocess.run(["explorer.exe", exe])


reopened = 0


def tick():
    global reopened
    set_flags()
    release()
    apps, owner = set(windows_app.windows().values()), port_owner()
    if not apps:
        return
    if owner is not None:
        if os.path.normcase(windows_app.image(owner)) == os.path.normcase(windows_app.installed()[2]):
            reopened = 0
        elif age(owner) is not None:
            note(f"다른 프로그램이 포트 {PORT} 를 쓰고 있음: {os.path.basename(windows_app.image(owner))}({owner}). 그것을 끄고 Paseo 를 다시 켜야 포트가 열림")
        return
    for pid in apps:
        up = age(pid)
        if up is None or up < STARTING_SEC:
            continue
        if up >= YOUNG_SEC:
            note(f"포트 없이 떠 있는 Paseo(pid {pid})는 쓰는 중으로 보고 그대로 둠. 앱을 껐다 켜면 포트가 열림")
        elif not windows_app.installed()[0]:
            note("모든 사용자용으로 설치된 Paseo 는 닫으면 관리자 승인 창이 뜰 수 있어 다시 열지 않음")
        elif reopened >= MAX_REOPENS:
            note(f"{MAX_REOPENS}번 다시 열어도 포트가 열리지 않아 더 닫지 않음(pid {pid})")
        elif not windows_app.installing():
            reopened += 1
            reopen(pid)


def stop_signal():
    return kernel32.CreateEventW(None, False, False, f"agent-core-paseo-debug-guard-stop-{PORT}")


def stop():
    kernel32.SetEvent(stop_signal())
    time.sleep(EVERY_SEC)  # 도는 가드가 받을 때까지 신호를 열어 둔다


def main(command=""):
    if command:
        return {"once": tick, "drop": drop_all, "stop": stop}[command]()
    mutex = kernel32.CreateMutexW(None, False, f"agent-core-paseo-debug-guard-{PORT}")
    if not mutex or ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
        return
    log("가드 시작")
    # apply 가 파일을 바꾸거나 지우면 끝낸다. 바꾼 것이면 작업 스케줄러가 새것을 띄운다.
    def version():
        return [os.path.exists(path) and os.path.getmtime(path) for path in (__file__, windows_app.__file__)]

    started, stopped = version(), stop_signal()
    while version() == started:
        try:
            tick()
        except (Exception, SystemExit) as error:  # 업데이트 설치 중에는 설치 기록이 잠깐 없다
            note(f"이번에는 보지 못함: {error}")
        if kernel32.WaitForSingleObject(stopped, EVERY_SEC * 1000) == 0:
            return log("가드 끝")


if __name__ == "__main__":
    main(*sys.argv[1:])

"""update.sh 가 Windows 에서 Paseo 앱을 보고 닫을 때 부른다. 알아내지 못하면 아무것도 내지 않고 실패로 끝난다.

  windows_app.py version      설치된 버전
  windows_app.py exe          설치된 Paseo.exe 의 경로
  windows_app.py own          이 사용자에게만 설치했으면 0 으로 끝난다(모든 사용자용은 설치할 때 관리자 승인 창이 뜬다)
  windows_app.py idle         마지막 입력 뒤 지난 초
  windows_app.py windows      앱의 보이는 창을 가진 프로세스 번호(쉼표로 이음)
  windows_app.py close        그 창을 사용자가 닫듯이 닫고 프로세스 번호를 낸다
  windows_app.py installing   업데이트 설치기가 돌고 있으면 yes, 아니면 no
"""
import ctypes
import os
import sys
import winreg
from ctypes import wintypes

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402

# 시험은 진짜 설치 기록 대신 제가 만든 자리를 본다.
UNINSTALL = os.environ.get("PASEO_UNINSTALL_KEY") or r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
user32 = ctypes.WinDLL("user32")
kernel32 = ctypes.WinDLL("kernel32")
kernel32.OpenProcess.restype = wintypes.HANDLE
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]


def installed():
    """(이 사용자용인가, 버전, Paseo.exe). 설치기가 「앱 제거」 목록에 적은 것을 읽는다."""
    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            entries = winreg.OpenKey(root, UNINSTALL, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY)
        except OSError:
            continue
        for i in range(winreg.QueryInfoKey(entries)[0]):
            with winreg.OpenKey(entries, winreg.EnumKey(entries, i)) as entry:
                try:
                    name, version, remove = (winreg.QueryValueEx(entry, key)[0] for key in ("DisplayName", "DisplayVersion", "UninstallString"))
                except OSError:
                    continue
            # UninstallString 은 "<설치 폴더>\Uninstall Paseo.exe" /currentuser 모양이다.
            exe = os.path.join(os.path.dirname(remove.split('"')[1]), "Paseo.exe") if remove.startswith('"') else ""
            if name in ("Paseo", f"Paseo {version}") and os.path.isfile(exe):
                return root == winreg.HKEY_CURRENT_USER, version, exe
    sys.exit("설치된 Paseo 를 찾지 못했습니다")


def image(pid):
    process = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not process:
        return ""
    path, size = ctypes.create_unicode_buffer(32768), wintypes.DWORD(32768)
    found = kernel32.QueryFullProcessImageNameW(wintypes.HANDLE(process), 0, path, ctypes.byref(size))
    kernel32.CloseHandle(wintypes.HANDLE(process))
    return path.value if found else ""


def windows():
    """설치된 앱의 보이는 창 {창: 프로세스 번호}. 데몬도 같은 Paseo.exe 로 돌지만 창이 없다."""
    exe, found = installed()[2], {}

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(window, _):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(wintypes.HWND(window), ctypes.byref(pid))
        if user32.IsWindowVisible(wintypes.HWND(window)) and os.path.normcase(image(pid.value)) == os.path.normcase(exe):
            found[window] = pid.value
        return True

    user32.EnumWindows(each, 0)
    return found


def idle():
    class LastInput(ctypes.Structure):
        _fields_ = [("size", wintypes.UINT), ("time", wintypes.DWORD)]

    last = LastInput(ctypes.sizeof(LastInput), 0)
    if not user32.GetLastInputInfo(ctypes.byref(last)):
        sys.exit("마지막 입력 시각을 읽지 못했습니다")
    # 둘 다 켠 뒤 지난 밀리초의 아래 32비트라 49일마다 0 으로 돌아간다.
    return ((kernel32.GetTickCount() - last.time) & 0xFFFFFFFF) // 1000


def installing():
    return any(process["name"].lower().startswith("paseo-setup-") for process in host.win_procs())


def main(command):
    if command == "version":
        print(installed()[1])
    elif command == "exe":
        print(installed()[2])
    elif command == "own":
        sys.exit(not installed()[0])
    elif command == "idle":
        print(idle())
    elif command == "installing":
        print("yes" if installing() else "no")
    elif command in ("windows", "close"):
        found = windows()
        if command == "close":
            for window in found:
                user32.PostMessageW(window, 0x0010, 0, 0)  # WM_CLOSE
        if found:
            print(",".join(map(str, sorted(set(found.values())))))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(*sys.argv[1:])

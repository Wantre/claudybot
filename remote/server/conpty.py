"""Vrai terminal (PTY) sans rien installer : pseudo-console Windows (ConPTY, Windows 10 1809+) appelée par ctypes.
Sert l'écran Terminal de l'espace Code (xterm.js côté app) : couleurs, curseur, programmes plein écran, Ctrl+C.
Chaque session est attachée à un dossier de projet ; liste rouge appliquée à chaque ligne tapée ; tout est journalisé."""
import ctypes, os, re, secrets, threading, time
from ctypes import wintypes
from core import common, redact

MAX_BUF = 2_000_000          # octets gardés par session (rejouables)
IDLE_KILL = 6 * 3600         # session sans lecteur depuis 6 h : fermée
SESSIONS = {}
LOCK = threading.Lock()

if os.name == "nt":
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    HPCON = wintypes.HANDLE
    class COORD(ctypes.Structure):
        _fields_ = [("X", ctypes.c_short), ("Y", ctypes.c_short)]
    class STARTUPINFOW(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("lpReserved", wintypes.LPWSTR), ("lpDesktop", wintypes.LPWSTR), ("lpTitle", wintypes.LPWSTR),
                    ("dwX", wintypes.DWORD), ("dwY", wintypes.DWORD), ("dwXSize", wintypes.DWORD), ("dwYSize", wintypes.DWORD),
                    ("dwXCountChars", wintypes.DWORD), ("dwYCountChars", wintypes.DWORD), ("dwFillAttribute", wintypes.DWORD),
                    ("dwFlags", wintypes.DWORD), ("wShowWindow", wintypes.WORD), ("cbReserved2", wintypes.WORD),
                    ("lpReserved2", ctypes.c_void_p), ("hStdInput", wintypes.HANDLE), ("hStdOutput", wintypes.HANDLE), ("hStdError", wintypes.HANDLE)]
    class STARTUPINFOEXW(ctypes.Structure):
        _fields_ = [("StartupInfo", STARTUPINFOW), ("lpAttributeList", ctypes.c_void_p)]
    class PROCESS_INFORMATION(ctypes.Structure):
        _fields_ = [("hProcess", wintypes.HANDLE), ("hThread", wintypes.HANDLE), ("dwProcessId", wintypes.DWORD), ("dwThreadId", wintypes.DWORD)]
    k32.CreatePseudoConsole.argtypes = [COORD, wintypes.HANDLE, wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(HPCON)]
    k32.CreatePseudoConsole.restype = ctypes.c_long
    k32.ResizePseudoConsole.argtypes = [HPCON, COORD]; k32.ResizePseudoConsole.restype = ctypes.c_long
    k32.ClosePseudoConsole.argtypes = [HPCON]; k32.ClosePseudoConsole.restype = None
    k32.CreatePipe.argtypes = [ctypes.POINTER(wintypes.HANDLE), ctypes.POINTER(wintypes.HANDLE), ctypes.c_void_p, wintypes.DWORD]
    k32.InitializeProcThreadAttributeList.argtypes = [ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.c_size_t)]
    k32.UpdateProcThreadAttribute.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
    k32.DeleteProcThreadAttributeList.argtypes = [ctypes.c_void_p]
    k32.CreateProcessW.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, wintypes.BOOL, wintypes.DWORD,
                                   ctypes.c_void_p, wintypes.LPCWSTR, ctypes.POINTER(STARTUPINFOEXW), ctypes.POINTER(PROCESS_INFORMATION)]
    k32.ReadFile.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    k32.WriteFile.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    k32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    k32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016
EXTENDED_STARTUPINFO_PRESENT = 0x00080000
CREATE_UNICODE_ENVIRONMENT = 0x00000400

def available():
    return os.name == "nt" and hasattr(ctypes.WinDLL("kernel32"), "CreatePseudoConsole")

# Terminal : en plus de la liste rouge générale, on refuse de défaire la garde (gestionnaire de touches) et d'ouvrir un
# shell interactif imbriqué (il n'aurait pas la garde de la touche Entrée).
PTY_RED = re.compile(r"(?i)((set|remove)-psreadlinekeyhandler|psconsolereadline|^\s*&?\s*(cmd|powershell|pwsh|bash|wsl)(\.exe)?"
                     r"(\s+(-nologo|-noprofile|-noexit|-nop|/k|-executionpolicy\s+\w+))*\s*$)")

def _guard_script(log):
    """Script donné à PowerShell au lancement : Entrée relit la ligne réelle (même rappelée par la flèche haut) avant de l'exécuter."""
    from remote.server import codespace
    q = lambda x: x.replace("'", "''")
    hist = os.environ.get("CLAUDYBOT_PTY_HISTORY")   # bancs d'essai : historique séparé (jamais celui de Monsieur)
    return (
        (f"Set-PSReadLineOption -HistorySavePath '{q(hist)}'\n" if hist else "") +
        f"$global:__cbRed = '{q(codespace.RED.pattern)}'; $global:__cbRed2 = '{q(PTY_RED.pattern)}'; $global:__cbLog = '{q(str(log))}'\n"
        "$global:__cbGuard = {\n"
        "  $l = $null; $c = $null; [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$l, [ref]$c)\n"
        "  if ($l -match $global:__cbRed -or $l -match $global:__cbRed2) {\n"
        "    [Microsoft.PowerShell.PSConsoleReadLine]::RevertLine()\n"
        "    Write-Host ''; Write-Host 'ClaudyBot : commande refusée (liste rouge).' -ForegroundColor Red\n"
        "    try { Add-Content -LiteralPath $global:__cbLog -Encoding UTF8 -Value ('{\"ts\": \"' + (Get-Date -Format s) + '\", \"pty\": \"' + $env:CLAUDYBOT_PTY + '\", \"event\": \"refused\", \"via\": \"shell\"}') } catch {}\n"
        "    [Microsoft.PowerShell.PSConsoleReadLine]::InvokePrompt()\n"
        "  } else { [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine() }\n"
        "}\n"
        "foreach ($k in 'Enter', 'Ctrl+j', 'Ctrl+m', 'Ctrl+o') { Set-PSReadLineKeyHandler -Key $k -BriefDescription ClaudyBotGarde -ScriptBlock $global:__cbGuard }\n"
        "Clear-Host\n")

class Pty:
    def __init__(self, cwd, cols=100, rows=30, shell=None):
        if not available():
            raise RuntimeError("pseudo-console Windows indisponible (Windows 10 1809 ou plus récent requis)")
        self.id = secrets.token_hex(6); self.cwd = cwd; self.cols, self.rows = cols, rows
        self.buf = bytearray(); self.base = 0; self.done = False; self.rc = None
        self.started = time.time(); self.seen = time.time(); self.lock = threading.Lock(); self.cv = threading.Condition(self.lock)
        self.line = ""   # ligne en cours de frappe (liste rouge)
        in_r, in_w, out_r, out_w = (wintypes.HANDLE() for _ in range(4))
        if not k32.CreatePipe(ctypes.byref(in_r), ctypes.byref(in_w), None, 0) or not k32.CreatePipe(ctypes.byref(out_r), ctypes.byref(out_w), None, 0):
            raise OSError(ctypes.get_last_error(), "CreatePipe")
        self.hpc = HPCON()
        hr = k32.CreatePseudoConsole(COORD(cols, rows), in_r, out_w, 0, ctypes.byref(self.hpc))
        if hr != 0:
            raise OSError(hr, "CreatePseudoConsole")
        k32.CloseHandle(in_r); k32.CloseHandle(out_w)   # appartiennent maintenant à la pseudo-console
        self.w, self.r = in_w, out_r
        size = ctypes.c_size_t(0)
        k32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
        self._attr = ctypes.create_string_buffer(size.value)
        if not k32.InitializeProcThreadAttributeList(self._attr, 1, 0, ctypes.byref(size)):
            raise OSError(ctypes.get_last_error(), "InitializeProcThreadAttributeList")
        if not k32.UpdateProcThreadAttribute(self._attr, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, self.hpc, ctypes.sizeof(HPCON), None, None):
            raise OSError(ctypes.get_last_error(), "UpdateProcThreadAttribute")
        si = STARTUPINFOEXW(); si.StartupInfo.cb = ctypes.sizeof(STARTUPINFOEXW); si.lpAttributeList = ctypes.cast(self._attr, ctypes.c_void_p)
        si.StartupInfo.dwFlags = 0x100   # STARTF_USESTDHANDLES, poignées nulles : la sortie va à la pseudo-console, pas au journal du serveur
        pi = PROCESS_INFORMATION()
        if shell:
            cmd = shell
        else:
            import base64
            enc = base64.b64encode(_guard_script(common.state("code-pty.jsonl")).encode("utf-16-le")).decode()
            cmd = "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -NoExit -EncodedCommand " + enc
        env = dict(os.environ, CLAUDYBOT_PTY=self.id, TERM="xterm-256color")
        envblock = ctypes.create_unicode_buffer("\0".join(f"{k}={v}" for k, v in env.items()) + "\0\0")
        if not k32.CreateProcessW(None, ctypes.create_unicode_buffer(cmd), None, None, False, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                                  envblock, cwd, ctypes.byref(si), ctypes.byref(pi)):
            raise OSError(ctypes.get_last_error(), "CreateProcessW")
        k32.CloseHandle(pi.hThread); self.hproc = pi.hProcess; self.pid = pi.dwProcessId
        threading.Thread(target=self._reader, daemon=True).start()
        threading.Thread(target=self._waiter, daemon=True).start()
        common.append_jsonl(common.state("code-pty.jsonl"), {"ts": common.iso(), "pty": self.id, "cwd": cwd, "pid": self.pid, "event": "open"})

    def _reader(self):
        b = ctypes.create_string_buffer(65536); n = wintypes.DWORD()
        while True:
            ok = k32.ReadFile(self.r, b, 65536, ctypes.byref(n), None)
            if not ok or n.value == 0:
                break
            with self.cv:
                self.buf += b.raw[:n.value]
                if len(self.buf) > MAX_BUF:
                    cut = len(self.buf) - MAX_BUF; del self.buf[:cut]; self.base += cut
                self.cv.notify_all()
        with self.cv:
            self.done = True; self.cv.notify_all()

    def _waiter(self):
        k32.WaitForSingleObject(self.hproc, 0xFFFFFFFF)
        code = wintypes.DWORD(); k32.GetExitCodeProcess(self.hproc, ctypes.byref(code)); self.rc = code.value
        common.append_jsonl(common.state("code-pty.jsonl"), {"ts": common.iso(), "pty": self.id, "event": "exit", "rc": self.rc, "secs": round(time.time() - self.started)})
        time.sleep(0.3)
        self._close_console()

    def _close_console(self):
        if getattr(self, "hpc", None):
            try: k32.ClosePseudoConsole(self.hpc)
            except Exception: pass
            self.hpc = None
        with self.cv:
            self.done = True; self.cv.notify_all()

    def write(self, data):
        from remote.server import codespace
        # liste rouge : appliquée à la ligne tapée au moment de la validation (Entrée)
        keys = re.sub(r"\x1b(\[[0-9;?]*[ -/]*[@-~]|O.|.)", "", data)   # séquences (flèches, focus…) hors de la ligne surveillée
        for ch in keys:
            if ch in "\r\n":
                l = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", self.line).strip(); self.line = ""
                if l and (codespace.RED.search(l) or PTY_RED.search(l)):
                    self._raw("\x03")   # annule la ligne dans le shell
                    with self.cv:
                        self.buf += "\r\n\x1b[31mClaudyBot : commande refusée (liste rouge).\x1b[0m\r\n".encode(); self.cv.notify_all()
                    common.append_jsonl(common.state("code-pty.jsonl"), {"ts": common.iso(), "pty": self.id, "event": "refused", "cmd": redact.redact(l)[:300]})
                    return False
                if l:
                    common.append_jsonl(common.state("code-pty.jsonl"), {"ts": common.iso(), "pty": self.id, "event": "cmd", "cmd": redact.redact(l)[:300]})
            elif ch == "\x7f" or ch == "\b":
                self.line = self.line[:-1]
            elif ch == "\x03" or ch == "\x15":
                self.line = ""
            elif ch >= " ":
                self.line += ch
        self._raw(data); self.seen = time.time()
        return True

    def _raw(self, data):
        raw = data.encode("utf-8"); n = wintypes.DWORD()
        k32.WriteFile(self.w, raw, len(raw), ctypes.byref(n), None)

    def resize(self, cols, rows):
        cols, rows = max(20, min(int(cols), 400)), max(5, min(int(rows), 200))
        if self.hpc and (cols, rows) != (self.cols, self.rows):
            k32.ResizePseudoConsole(self.hpc, COORD(cols, rows)); self.cols, self.rows = cols, rows

    def read(self, since, wait=20.0):
        """Octets depuis l'offset `since` (absolu) ; attend jusqu'à `wait` s s'il n'y a rien de nouveau."""
        self.seen = time.time(); end = time.time() + wait
        with self.cv:
            while self.base + len(self.buf) <= since and not self.done and time.time() < end:
                self.cv.wait(max(0.05, end - time.time()))
            start = max(since, self.base)
            data = bytes(self.buf[start - self.base:])
            return {"data": data.decode("utf-8", "replace"), "next": self.base + len(self.buf), "done": self.done, "rc": self.rc, "reset": since < self.base}

    def kill(self):
        if not self.done and self.hproc:
            k32.TerminateProcess(self.hproc, 1)
        common.append_jsonl(common.state("code-pty.jsonl"), {"ts": common.iso(), "pty": self.id, "event": "close"})

    def public(self):
        return {"id": self.id, "cwd": self.cwd, "started": self.started, "done": self.done, "rc": self.rc, "cols": self.cols, "rows": self.rows}

def open_session(cwd, cols=100, rows=30, read_only=False):
    if read_only:
        raise PermissionError("projet en lecture seule : pas de terminal interactif")
    _gc()
    with LOCK:
        if len([s for s in SESSIONS.values() if not s.done]) >= 8:
            raise ValueError("8 terminaux ouverts au maximum : fermez-en un")
        p = Pty(cwd, cols, rows); SESSIONS[p.id] = p
    return p

class Gone(LookupError):
    """Terminal inconnu ou fermé : renvoyé en 404 (l'app arrête alors de le relire)."""

def get(pid):
    p = SESSIONS.get(pid or "")
    if not p:
        raise Gone("terminal inconnu ou fermé")
    return p

def close(pid):
    p = get(pid); p.kill(); SESSIONS.pop(pid, None); return {"ok": True}

def list_sessions(cwd=None):
    _gc()
    return [p.public() for p in SESSIONS.values() if not cwd or p.cwd == cwd]

def _gc():
    now = time.time()
    for k, p in list(SESSIONS.items()):
        if (p.done and now - p.seen > 600) or now - p.seen > IDLE_KILL:
            p.kill(); SESSIONS.pop(k, None)

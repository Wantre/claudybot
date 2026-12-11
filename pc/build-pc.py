"""Construit ClaudyBot-Setup.exe (installeur et application en un fichier), sans rien télécharger.
  python build-pc.py <dossier contenant remote/ core/ config/> <version> <sortie.exe>
Outils : le compilateur C# livré avec Windows (.NET Framework 4) et le paquet NuGet Microsoft.Web.WebView2 déjà présent."""
import io, os, pathlib, subprocess, sys, tempfile, zipfile

HERE = pathlib.Path(__file__).resolve().parent
FRAMEWORK = pathlib.Path(os.environ["SystemRoot"]) / "Microsoft.NET" / "Framework64" / "v4.0.30319"
WEBVIEW = os.environ.get("WEBVIEW2_PKG")


def webview():
    if WEBVIEW:
        return pathlib.Path(WEBVIEW)
    base = pathlib.Path.home() / ".nuget" / "packages" / "microsoft.web.webview2"
    found = sorted(base.glob("*"), key=lambda p: tuple(int(x) if x.isdigit() else 0 for x in p.name.split(".")))
    if not found:
        raise SystemExit("paquet NuGet Microsoft.Web.WebView2 introuvable (variable WEBVIEW2_PKG)")
    return found[-1]


def payload(src):
    """Le code à installer, dans un ordre et avec des dates fixes (deux constructions identiques donnent le même contenu)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for top in ("config", "core", "remote"):
            for f in sorted((src / top).rglob("*")):
                rel = f.relative_to(src)
                if f.is_file() and "__pycache__" not in rel.parts and f.suffix != ".pyc" and ".bak" not in f.name and not f.name.endswith(".local.json"):
                    z.writestr(zipfile.ZipInfo(rel.as_posix(), (2020, 1, 1, 0, 0, 0)), f.read_bytes(), zipfile.ZIP_DEFLATED)
    return buf.getvalue()


def build(src, version, out):
    src, out = pathlib.Path(src).resolve(), pathlib.Path(out).resolve()
    pkg = webview()
    core, forms = pkg / "lib" / "net462" / "Microsoft.Web.WebView2.Core.dll", pkg / "lib" / "net462" / "Microsoft.Web.WebView2.WinForms.dll"
    loader = pkg / "runtimes" / "win-x64" / "native" / "WebView2Loader.dll"
    icon = src / "remote" / "pcapp" / "claudybot.ico"
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        (t / "ClaudyBot.cs").write_text((HERE / "ClaudyBot.cs").read_text(encoding="utf-8").replace("@VERSION@", version), encoding="utf-8-sig")
        (t / "payload.zip").write_bytes(payload(src))
        (t / "version.txt").write_text(version, encoding="ascii")
        out.parent.mkdir(parents=True, exist_ok=True)
        res = [(core, core.name), (forms, forms.name), (loader, loader.name), (t / "payload.zip", "payload.zip"), (t / "version.txt", "version.txt")]
        refs = [core, forms, "System.dll", "System.Core.dll", "System.Drawing.dll", "System.Windows.Forms.dll", "System.IO.Compression.dll", "System.IO.Compression.FileSystem.dll", "System.Web.Extensions.dll"]
        cmd = [str(FRAMEWORK / "csc.exe"), "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/utf8output", f"/out:{out}",
               f"/win32manifest:{HERE / 'app.manifest'}", f"/win32icon:{icon}",
               *[f"/reference:{r}" for r in refs], *[f"/resource:{f},{n}" for f, n in res], str(t / "ClaudyBot.cs")]
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        print((r.stdout + r.stderr).strip())
        if r.returncode:
            raise SystemExit("la compilation a échoué")
    print(f"{out.name} : {out.stat().st_size // 1024} Ko, version {version}")
    return out


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    build(*sys.argv[1:])

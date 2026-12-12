"""Construit l'APK ClaudyBot sur Windows, sans Gradle : aapt2 + javac + d8 + zipalign + apksigner.
SDK : ClaudyBot-project/tools/android-sdk. Clé : %LOCALAPPDATA%/ClaudyBot/android-keystore/claudybot.jks,
mot de passe lu au coffre Windows (ANDROID_KEYSTORE_PASS), passé par variable d'environnement, jamais écrit.
Sortie : out/ClaudyBot.apk (out/ est reconstructible).

2.31 : le numéro de l'APK EST celui de ClaudyBot (VERSION de server.py : 2.31.0 -> versionName 2.31.0, versionCode 23100),
calculé à chaque construction : plus aucun numéro à penser à changer. L'application (pages, scripts, polices) est aussi embarquée
dans l'APK (assets/shell.zip) : elle s'ouvre même sans PC, et sa version est celle de l'APK.
  --public            version à publier (aucune adresse de réseau privé)
  --app <dossier>     pages de l'application à embarquer (défaut : source/pack/remote/app)
  --server <fichier>  server.py qui donne VERSION et la règle CSP (défaut : celui du pack)"""
import ast, glob, hashlib, os, pathlib, re, shutil, subprocess, sys, zipfile

HERE = pathlib.Path(__file__).resolve().parent
PROJ = HERE.parents[1]
SDK = PROJ / "tools" / "android-sdk"; BT = SDK / "build-tools" / "35.0.0"; JAR = SDK / "platforms" / "android-34" / "android.jar"
JDK = pathlib.Path(r"C:\Program Files\Java\jdk-21.0.10")
KS = pathlib.Path(os.environ["LOCALAPPDATA"]) / "ClaudyBot" / "android-keystore" / "claudybot.jks"
if not KS.is_file():   # cle creee depuis une application empaquetee (MSIX) : Windows la range dans le cache de cette application
    KS = next(iter(pathlib.Path(os.environ["LOCALAPPDATA"]).glob("Packages/*/LocalCache/Local/ClaudyBot/android-keystore/claudybot.jks")), KS)
sys.path.insert(0, str(PROJ / "source" / "pack"))
from core import vault  # noqa: E402

def run(*a, **kw):
    print(">", " ".join(str(x) for x in a[:3]), "…", flush=True)
    subprocess.run([str(x) for x in a], check=True, **kw)

env = dict(os.environ, JAVA_HOME=str(JDK), PATH=str(JDK / "bin") + os.pathsep + os.environ["PATH"])
PUBLIC = "--public" in sys.argv   # version à publier : aucune adresse de réseau privé dedans


def option(name, default):
    return pathlib.Path(sys.argv[sys.argv.index(name) + 1]).resolve() if name in sys.argv else default


APP = option("--app", PROJ / "source" / "pack" / "remote" / "app")
SERVER = option("--server", PROJ / "source" / "pack" / "remote" / "server" / "server.py")


def server_facts():
    """VERSION et CSP lus dans server.py sans l'importer."""
    got = {}
    for node in ast.parse(SERVER.read_text(encoding="utf-8")).body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and node.targets[0].id in ("VERSION", "CSP"):
            got[node.targets[0].id] = ast.literal_eval(node.value)
    if not re.fullmatch(r"\d+\.\d+\.\d+", got.get("VERSION", "")) or not got.get("CSP"):
        sys.exit("VERSION ou CSP introuvable dans " + str(SERVER))
    return got["VERSION"], got["CSP"]


def code_of(version):
    a, b, c = (int(x) for x in version.split("."))
    if b > 99 or c > 99:
        sys.exit("numéro de version trop grand pour un versionCode")
    return a * 10000 + b * 100 + c


def shell_zip(dest, version, csp):
    """Copie embarquée de l'application : mêmes règles que /shell.json du serveur (aucune donnée, ni capture, ni .md, ni sw.js)."""
    files = sorted("/" + f.relative_to(APP).as_posix() for f in APP.rglob("*")
                   if f.is_file() and f.relative_to(APP).parts[0] != "screenshots" and f.suffix not in (".md", ".bak") and f.name != "sw.js" and ".bak" not in f.name)
    if "/index.html" not in files:
        sys.exit("pas d'index.html dans " + str(APP))
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        import json
        z.writestr("shell.json", json.dumps({"v": version, "csp": csp, "files": files}, ensure_ascii=False))
        for f in files:
            z.write(APP / f[1:], "files" + f)
    return len(files)
out = HERE / ("out-public" if PUBLIC else "out")
shutil.rmtree(out, ignore_errors=True)
for d in ("gen", "cls"):
    (out / d).mkdir(parents=True)
res = HERE / "res"
if PUBLIC:
    res = out / "res"
    shutil.copytree(HERE / "res", res)
    (res / "raw" / "defaults.json").write_text('{"servers":[],"names":[]}', encoding="utf-8")
VERSION, CSP = server_facts()
manifest = re.sub(r'android:versionCode="\d+" android:versionName="[^"]*"', f'android:versionCode="{code_of(VERSION)}" android:versionName="{VERSION}"',
                  (HERE / "AndroidManifest.xml").read_text(encoding="utf-8"), count=1)
if f'android:versionName="{VERSION}"' not in manifest:
    sys.exit("versionName introuvable dans AndroidManifest.xml")
(out / "AndroidManifest.xml").write_text(manifest, encoding="utf-8")
(out / "assets").mkdir()
print("application embarquée :", shell_zip(out / "assets" / "shell.zip", VERSION, CSP), "fichiers, version", VERSION)
run(BT / "aapt2.exe", "compile", "--dir", res, "-o", out / "res.zip")
run(BT / "aapt2.exe", "link", "-o", out / "base.apk", "-I", JAR, "--manifest", out / "AndroidManifest.xml", "--java", out / "gen",
    "-A", out / "assets", "--min-sdk-version", "26", "--target-sdk-version", "34", out / "res.zip")
srcs = glob.glob(str(HERE / "src" / "**" / "*.java"), recursive=True) + glob.glob(str(out / "gen" / "**" / "*.java"), recursive=True)
run(JDK / "bin" / "javac.exe", "-encoding", "UTF-8", "--release", "8", "-classpath", JAR, "-d", out / "cls", *srcs, env=env)
classes = glob.glob(str(out / "cls" / "fr" / "wantre" / "claudybot" / "*.class"))
run("cmd", "/c", BT / "d8.bat", "--release", "--min-api", "26", "--lib", JAR, "--output", out, *classes, env=env)
shutil.copy(out / "base.apk", out / "unsigned.apk")
with zipfile.ZipFile(out / "unsigned.apk", "a") as z:
    z.write(out / "classes.dex", "classes.dex")
run(BT / "zipalign.exe", "-f", "4", out / "unsigned.apk", out / "aligned.apk")
pw = vault.get("ANDROID_KEYSTORE_PASS")
if not pw:
    sys.exit("mot de passe de la clé absent du coffre")
run("cmd", "/c", BT / "apksigner.bat", "sign", "--ks", KS, "--ks-pass", "env:KSP", "--key-pass", "env:KSP", "--ks-key-alias", "claudybot",
    "--out", out / "ClaudyBot.apk", out / "aligned.apk", env=dict(env, KSP=pw))
run("cmd", "/c", BT / "apksigner.bat", "verify", out / "ClaudyBot.apk", env=env)
b = (out / "ClaudyBot.apk").read_bytes()
badge = subprocess.run([str(BT / "aapt2.exe"), "dump", "badging", str(out / "ClaudyBot.apk")], capture_output=True, text=True, errors="replace").stdout
if f"versionName='{VERSION}'" not in badge:
    sys.exit("l'APK construit n'annonce pas la version " + VERSION)
print("OK", out / "ClaudyBot.apk", "version", VERSION, "code", code_of(VERSION), len(b), "octets", hashlib.sha256(b).hexdigest())

"""Construit l'APK ClaudyBot sur Windows, sans Gradle : aapt2 + javac + d8 + zipalign + apksigner.
SDK : ClaudyBot-project/tools/android-sdk. Clé : %LOCALAPPDATA%/ClaudyBot/android-keystore/claudybot.jks,
mot de passe lu au coffre Windows (ANDROID_KEYSTORE_PASS), passé par variable d'environnement, jamais écrit.
Sortie : out/ClaudyBot.apk (out/ est reconstructible)."""
import glob, hashlib, os, pathlib, shutil, subprocess, sys, zipfile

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
out = HERE / ("out-public" if PUBLIC else "out")
shutil.rmtree(out, ignore_errors=True)
for d in ("gen", "cls"):
    (out / d).mkdir(parents=True)
res = HERE / "res"
if PUBLIC:
    res = out / "res"
    shutil.copytree(HERE / "res", res)
    (res / "raw" / "defaults.json").write_text('{"servers":[],"names":[]}', encoding="utf-8")
run(BT / "aapt2.exe", "compile", "--dir", res, "-o", out / "res.zip")
run(BT / "aapt2.exe", "link", "-o", out / "base.apk", "-I", JAR, "--manifest", HERE / "AndroidManifest.xml", "--java", out / "gen",
    "--min-sdk-version", "26", "--target-sdk-version", "34", out / "res.zip")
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
print("OK", out / "ClaudyBot.apk", len(b), "octets", hashlib.sha256(b).hexdigest())

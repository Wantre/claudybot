// ClaudyBot pour Windows (2.24) : un seul fichier, qui installe puis sert d'application.
// - Première ouverture : vérifie Python, Claude Code et Tailscale, puis installe le serveur (remote/install-remote.ps1, inclus).
// - Ensuite : relance le serveur s'il ne répond pas et ouvre l'application dans sa fenêtre (WebView2, fourni par Windows).
// Aucun droit administrateur (manifeste « asInvoker »). Compilé avec le compilateur de .NET Framework : C# 5.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("ClaudyBot")]
[assembly: AssemblyProduct("ClaudyBot")]
[assembly: AssemblyDescription("Claude Code de votre PC, partout")]
[assembly: AssemblyCompany("Wantre")]
[assembly: AssemblyVersion("@VERSION@.0")]
[assembly: AssemblyFileVersion("@VERSION@.0")]

namespace ClaudyBot
{
    static class Theme
    {
        public static readonly Color Paper = Color.FromArgb(247, 238, 232);
        public static readonly Color Card = Color.FromArgb(255, 250, 247);
        public static readonly Color Ink = Color.FromArgb(37, 23, 17);
        public static readonly Color Soft = Color.FromArgb(120, 100, 90);
        public static readonly Color Terra = Color.FromArgb(196, 82, 44);
        public static readonly Color Ok = Color.FromArgb(86, 132, 76);
    }

    static class Program
    {
        public const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        public const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\ClaudyBot";
        public static string Root;
        static Mutex single;

        [STAThread]
        static void Main(string[] args)
        {
            AppDomain.CurrentDomain.AssemblyResolve += Resolve;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string forced = null;
            bool uninstall = false, assistant = false, silent = false, far = false, auto = true, links = true;
            string journal = null;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--root" && i + 1 < args.Length) forced = args[++i];
                else if (args[i] == "--uninstall") uninstall = true;
                else if (args[i] == "--assistant") assistant = true;
                else if (args[i] == "--install") silent = true;   // installation sans fenêtre (scripts, plusieurs PC)
                else if (args[i] == "--remote") far = true;
                else if (args[i] == "--no-autostart") auto = false;
                else if (args[i] == "--no-shortcuts") links = false;
                else if (args[i] == "--log" && i + 1 < args.Length) journal = args[++i];
                else if (args[i] == "--port" && i + 1 < args.Length) { int n; if (int.TryParse(args[++i], out n)) Setup.ForcedPort = n; }
            }
            Root = FindRoot(forced);
            if (uninstall) { Setup.Uninstall(); return; }
            if (silent)
            {
                Action<string> write = delegate(string line) { if (journal != null) lock (typeof(Program)) File.AppendAllText(journal, line + Environment.NewLine, Encoding.UTF8); };
                try { Setup.Install(far, auto, links, write); }
                catch (Exception e) { write("Échec : " + e.Message); Environment.ExitCode = 1; }
                return;
            }

            bool mine;
            string key = "Local\\ClaudyBotApp-" + Math.Abs(Root.ToLowerInvariant().GetHashCode());
            single = new Mutex(true, key, out mine);
            var show = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-show");
            if (!mine) { show.Set(); return; }   // déjà ouvert : on ramène sa fenêtre devant

            bool installed = Setup.Installed;
            if (!installed || assistant || Setup.PayloadIsNewer())
            {
                using (var w = new SetupForm()) { Application.Run(w); if (!w.OpenApp) return; }
            }
            RunApp(show);
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        static void RunApp(EventWaitHandle show)
        {
            var form = new AppForm();
            var t = new Thread(delegate()
            {
                while (show.WaitOne())
                    if (form.IsHandleCreated) form.BeginInvoke(new MethodInvoker(form.Surface));
            });
            t.IsBackground = true;
            t.Start();
            Application.Run(form);
        }

        static Assembly Resolve(object sender, ResolveEventArgs e)
        {
            string name = new AssemblyName(e.Name).Name + ".dll";
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            {
                if (s == null) return null;
                var b = new byte[s.Length];
                int off = 0;
                while (off < b.Length) off += s.Read(b, off, b.Length - off);
                return Assembly.Load(b);
            }
        }

        static string FindRoot(string forced)
        {
            if (forced != null) return Path.GetFullPath(forced);
            string dir = Path.GetDirectoryName(Application.ExecutablePath);
            if (string.Equals(Path.GetFileName(dir), "app", StringComparison.OrdinalIgnoreCase))
            {
                string up = Path.GetDirectoryName(dir);
                if (File.Exists(Path.Combine(up, @"remote\server\server.py"))) return up;
            }
            var m = Regex.Match(RunCommand(), "\"([^\"]+)\\\\remote\\\\server\\\\server\\.py\"", RegexOptions.IgnoreCase);
            if (m.Success && File.Exists(Path.Combine(m.Groups[1].Value, @"remote\server\server.py"))) return m.Groups[1].Value;
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClaudyBotRemote");
        }

        public static string RunCommand()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(RunKey))
                return k == null ? "" : (k.GetValue("ClaudyBotRemote") as string ?? "");
        }
    }

    // ------------------------------------------------------------------ ce qu'il y a sur le PC
    static class Machine
    {
        static string Env(string k) { return Environment.GetEnvironmentVariable(k) ?? ""; }

        public static int Run(string exe, string args, int ms, out string output)
        {
            output = "";
            try
            {
                var p = new Process();
                p.StartInfo = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
                var sb = new StringBuilder();
                p.OutputDataReceived += delegate(object s, DataReceivedEventArgs d) { if (d.Data != null) sb.AppendLine(d.Data); };
                p.ErrorDataReceived += delegate { };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                if (!p.WaitForExit(ms)) { p.Kill(); return -1; }   // seulement le processus que nous venons de lancer
                p.WaitForExit();
                output = sb.ToString().Trim();
                return p.ExitCode;
            }
            catch (Exception) { return -1; }
        }

        static IEnumerable<string> OnPath(string name)
        {
            foreach (var d in Env("PATH").Split(';'))
            {
                if (d.Trim().Length == 0) continue;
                string f = null;
                try { f = Path.Combine(d.Trim().Trim('"'), name); } catch (ArgumentException) { }
                if (f != null && File.Exists(f)) yield return f;
            }
        }

        static IEnumerable<string> Under(string root, string pattern)
        {
            if (root.Length == 0 || !Directory.Exists(root)) yield break;
            string[] found;
            try { found = Directory.GetDirectories(root, pattern); } catch (Exception) { yield break; }
            Array.Sort(found, StringComparer.OrdinalIgnoreCase);
            Array.Reverse(found);
            foreach (var d in found) yield return d;
        }

        public static string Python()
        {
            var c = new List<string>(OnPath("python.exe"));
            string o;
            foreach (var py in OnPath("py.exe")) if (Run(py, "-3 -c \"import sys;print(sys.executable)\"", 10000, out o) == 0) c.Add(o);
            foreach (var d in Under(Path.Combine(Env("LOCALAPPDATA"), @"Programs\Python"), "Python3*")) c.Add(Path.Combine(d, "python.exe"));
            foreach (var d in Under(Env("ProgramFiles"), "Python3*")) c.Add(Path.Combine(d, "python.exe"));
            foreach (var p in c)   // le « python » du Microsoft Store est un raccourci vide : on exécute avant de retenir
                if (File.Exists(p) && Run(p, "-c \"import sys;print(int(sys.version_info>=(3,10)))\"", 10000, out o) == 0 && o == "1") return p;
            return null;
        }

        public static string Claude()
        {
            foreach (var n in new[] { "claude.exe", "claude.cmd" }) foreach (var f in OnPath(n)) return f;
            string native = Path.Combine(Env("USERPROFILE"), @".local\bin\claude.exe");
            if (File.Exists(native)) return native;
            var roots = new List<string>();
            foreach (var d in Under(Path.Combine(Env("LOCALAPPDATA"), "Claude-Data"), "*")) roots.Add(Path.Combine(d, "claude-code"));
            roots.Add(Path.Combine(Env("APPDATA"), @"Claude\claude-code"));
            foreach (var d in Under(Path.Combine(Env("LOCALAPPDATA"), "Packages"), "Claude_*")) roots.Add(Path.Combine(d, @"LocalCache\Roaming\Claude\claude-code"));
            foreach (var r in roots)
                foreach (var v in Under(r, "*"))
                    foreach (var h in Under(v, "*"))
                        if (File.Exists(Path.Combine(h, "claude.exe"))) return Path.Combine(h, "claude.exe");
            return null;
        }

        /// <returns>null : pas installé ; "" : installé mais non connecté ; sinon le nom de ce PC sur le réseau privé.</returns>
        public static string Tailscale()
        {
            string exe = null;
            foreach (var f in OnPath("tailscale.exe")) { exe = f; break; }
            if (exe == null) { var p = Path.Combine(Env("ProgramFiles"), @"Tailscale\tailscale.exe"); if (File.Exists(p)) exe = p; }
            if (exe == null) return null;
            string o;
            if (Run(exe, "status --json", 15000, out o) != 0 || !Regex.IsMatch(o, "\"BackendState\":\\s*\"Running\"")) return "";
            var m = Regex.Match(o, "\"Self\":\\s*\\{.*?\"DNSName\":\\s*\"([^\"]*?)\\.?\"", RegexOptions.Singleline);
            return m.Success && m.Groups[1].Value.Length > 0 ? m.Groups[1].Value : Environment.MachineName.ToLowerInvariant();
        }
    }

    // ------------------------------------------------------------------ installation et serveur local
    static class Setup
    {
        static string ServerPy { get { return Path.Combine(Program.Root, @"remote\server\server.py"); } }
        public static bool Installed { get { return File.Exists(ServerPy); } }

        public static string Setting(string key)
        {
            foreach (var f in new[] { "claudybot.local.json", "claudybot.config.json" })
            {
                try
                {
                    var m = Regex.Match(File.ReadAllText(Path.Combine(Program.Root, "config", f)), "\"" + key + "\"\\s*:\\s*(\"([^\"]*)\"|[0-9]+|true|false)");
                    if (m.Success) return m.Groups[2].Success ? m.Groups[2].Value : m.Groups[1].Value;
                }
                catch (IOException) { }
            }
            return null;
        }

        public static int ForcedPort;

        public static int Port
        {
            get { int p; return ForcedPort > 0 ? ForcedPort : int.TryParse(Setting("port"), out p) && p > 0 && p < 65536 ? p : 8791; }
        }

        public static string Url { get { return "http://127.0.0.1:" + Port + "/"; } }

        public static string Resource(string name)
        {
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
                return s == null ? null : new StreamReader(s, Encoding.UTF8).ReadToEnd().Trim();
        }

        public static string InstalledVersion()
        {
            try { var m = Regex.Match(File.ReadAllText(ServerPy), "^VERSION\\s*=\\s*\"([^\"]+)\"", RegexOptions.Multiline); return m.Success ? m.Groups[1].Value : null; }
            catch (IOException) { return null; }
        }

        public static bool PayloadIsNewer()
        {
            Version have, mine;
            return Version.TryParse(InstalledVersion() ?? "", out have) && Version.TryParse(Resource("version.txt") ?? "", out mine) && mine > have;
        }

        public static bool Alive()
        {
            try
            {
                var rq = (HttpWebRequest)WebRequest.Create(Url + "api/hello");
                rq.Proxy = null;
                rq.Timeout = 2500;
                rq.Headers["X-CBR"] = "1";
                using (var rs = rq.GetResponse())
                using (var r = new StreamReader(rs.GetResponseStream()))
                    return r.ReadToEnd().Contains("claudybot-remote");
            }
            catch (WebException) { return false; }
            catch (IOException) { return false; }
        }

        /// <summary>Relance le serveur s'il ne répond pas (rien n'est arrêté de force).</summary>
        public static bool EnsureServer()
        {
            if (Alive()) return true;
            if (!Installed) return false;
            var m = Regex.Match(Program.RunCommand(), "^\"([^\"]+pythonw?\\.exe)\"", RegexOptions.IgnoreCase);
            string py = m.Success && File.Exists(m.Groups[1].Value) ? m.Groups[1].Value : Machine.Python();
            if (py == null) return false;
            string quiet = Path.Combine(Path.GetDirectoryName(py), "pythonw.exe");
            var si = new ProcessStartInfo(File.Exists(quiet) ? quiet : py, "\"" + ServerPy + "\" --replace");
            si.UseShellExecute = false;
            si.CreateNoWindow = true;
            si.WorkingDirectory = Program.Root;
            si.EnvironmentVariables["CLAUDYBOT_ROOT"] = Program.Root;
            Process.Start(si);
            for (int i = 0; i < 60; i++) { Thread.Sleep(500); if (Alive()) return true; }
            return false;
        }

        static string Quote(string s) { return "'" + s.Replace("'", "''") + "'"; }

        static int PowerShell(string command, Action<string> log)
        {
            var p = new Process();
            string full = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + command;
            p.StartInfo = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes(full)))
            { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8 };
            p.OutputDataReceived += delegate(object s, DataReceivedEventArgs d) { if (d.Data != null) log(d.Data); };
            p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs d) { if (d.Data != null && !d.Data.StartsWith("#< CLIXML") && !d.Data.StartsWith("<Objs")) log(d.Data); };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            p.WaitForExit();
            return p.ExitCode;
        }

        public static void Install(bool remoteAccess, bool autostart, bool shortcuts, Action<string> log)
        {
            string tmp = Path.Combine(Path.GetTempPath(), "claudybot-setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(tmp);
            try
            {
                using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                using (var z = new ZipArchive(s, ZipArchiveMode.Read))
                    z.ExtractToDirectory(tmp);
                var cmd = new StringBuilder("& " + Quote(Path.Combine(tmp, @"remote\install-remote.ps1")) + " -Root " + Quote(Program.Root) + " -Port " + Port);
                string name = Setting("name");
                if (!string.IsNullOrEmpty(name)) cmd.Append(" -Name " + Quote(name));
                if (remoteAccess) cmd.Append(" -Serve");
                if (!autostart) cmd.Append(" -NoAutostart");
                if (PowerShell(cmd.ToString(), log) != 0 || !Installed) throw new InvalidOperationException("l'installation s'est arrêtée avant la fin (voir le journal)");
            }
            finally
            {
                try { Directory.Delete(tmp, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
            if (!EnsureServer()) throw new InvalidOperationException("le serveur ne répond pas : voir " + Path.Combine(Program.Root, @"state\errors.jsonl"));
            string exe = CopySelf();
            if (shortcuts) { Shortcuts(exe); Register(exe); }
            log("Terminé.");
        }

        static string CopySelf()
        {
            string dir = Path.Combine(Program.Root, "app"), target = Path.Combine(dir, "ClaudyBot.exe");
            Directory.CreateDirectory(dir);
            if (string.Equals(Application.ExecutablePath, target, StringComparison.OrdinalIgnoreCase)) return target;
            if (File.Exists(target))
            {
                string old = target + ".ancien";
                if (File.Exists(old)) File.Delete(old);
                File.Move(target, old);   // retour arrière : l'ancienne application est gardée
            }
            File.Copy(Application.ExecutablePath, target);
            return target;
        }

        static string[] ShortcutPaths()
        {
            return new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "ClaudyBot.lnk"),
                           Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "ClaudyBot.lnk") };
        }

        static void Shortcuts(string exe)
        {
            Type t = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(t);
            foreach (var lnk in ShortcutPaths())
            {
                object s = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                var st = s.GetType();
                st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, s, new object[] { exe });
                st.InvokeMember("Arguments", BindingFlags.SetProperty, null, s, new object[] { "" });
                st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, s, new object[] { Program.Root });
                st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, s, new object[] { exe + ",0" });
                st.InvokeMember("Description", BindingFlags.SetProperty, null, s, new object[] { "ClaudyBot" });
                st.InvokeMember("Save", BindingFlags.InvokeMethod, null, s, null);
            }
        }

        /// <summary>Entrée dans « Applications installées » de Windows, pour pouvoir le retirer comme un autre logiciel.</summary>
        static void Register(string exe)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(Program.UninstallKey))
            {
                k.SetValue("DisplayName", "ClaudyBot");
                k.SetValue("DisplayVersion", Resource("version.txt") ?? "");
                k.SetValue("Publisher", "Wantre");
                k.SetValue("DisplayIcon", exe);
                k.SetValue("InstallLocation", Program.Root);
                k.SetValue("UninstallString", "\"" + exe + "\" --uninstall");
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }

        public static void Uninstall()
        {
            if (MessageBox.Show("Retirer ClaudyBot ?\n\nLe démarrage automatique, l'accès à distance et les raccourcis sont retirés. Vos conversations, vos réglages et vos fichiers restent dans\n" + Program.Root,
                "ClaudyBot", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
            string script = Path.Combine(Program.Root, @"remote\install-remote.ps1");
            if (File.Exists(script)) PowerShell("& " + Quote(script) + " -Root " + Quote(Program.Root) + " -Uninstall", delegate { });
            foreach (var l in ShortcutPaths()) if (File.Exists(l)) File.Delete(l);
            Registry.CurrentUser.DeleteSubKeyTree(Program.UninstallKey, false);
            MessageBox.Show("ClaudyBot est retiré. Le serveur encore ouvert s'arrêtera à la fermeture de la session Windows.", "ClaudyBot", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
    }

    // ------------------------------------------------------------------ assistant d'installation
    sealed class SetupForm : Form
    {
        public bool OpenApp;
        readonly Label[] state = new Label[3];
        readonly LinkLabel[] get = new LinkLabel[3];
        readonly CheckBox remote = new CheckBox(), autostart = new CheckBox();
        readonly Button go = new Button(), again = new Button(), later = new Button();
        readonly TextBox log = new TextBox();
        readonly Label note = new Label();
        bool python, claude, busy;

        static readonly string[] Names = { "Python 3.10 ou plus récent", "Claude Code", "Tailscale (pour le téléphone)" };
        static readonly string[] Pages = { "https://www.python.org/downloads/windows/", "https://code.claude.com/docs/en/setup", "https://tailscale.com/download/windows" };

        public SetupForm()
        {
            Text = "ClaudyBot";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(600, 560);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Paper;
            ForeColor = Theme.Ink;
            Font = new Font("Segoe UI", 10F);

            bool update = Setup.Installed;
            Add(new Label { Text = update ? "Mettre ClaudyBot à jour" : "Installer ClaudyBot", Font = new Font("Georgia", 22F), AutoSize = true }, 32, 24);
            Add(new Label { Text = update ? "Version " + Setup.InstalledVersion() + " installée. Vos données ne sont pas touchées." : "Claude Code de ce PC, sur ce PC et sur votre téléphone. Sans compte en plus.",
                            ForeColor = Theme.Soft, AutoSize = false, Size = new Size(536, 22) }, 34, 70);

            var card = new Panel { BackColor = Theme.Card, Size = new Size(536, 168) };
            Add(card, 32, 104);
            for (int i = 0; i < 3; i++)
            {
                int y = 12 + i * 52;
                card.Controls.Add(new Label { Text = Names[i], Location = new Point(16, y), AutoSize = true, Font = new Font("Segoe UI Semibold", 10F) });
                state[i] = new Label { Text = "Vérification…", Location = new Point(16, y + 21), Size = new Size(390, 20), ForeColor = Theme.Soft, Font = new Font("Segoe UI", 9F), AutoEllipsis = true };
                card.Controls.Add(state[i]);
                string url = Pages[i];
                get[i] = new LinkLabel { Text = "Télécharger", Location = new Point(430, y + 10), AutoSize = true, LinkColor = Theme.Terra, Visible = false };
                get[i].LinkClicked += delegate { Process.Start(url); };
                card.Controls.Add(get[i]);
            }

            remote.Text = "Accès depuis mon téléphone (réseau privé Tailscale)";
            remote.AutoSize = true;
            remote.Enabled = false;
            Add(remote, 34, 286);
            autostart.Text = "Démarrer avec Windows";
            autostart.AutoSize = true;
            autostart.Checked = true;
            Add(autostart, 34, 314);

            Style(go, update ? "Mettre à jour" : "Installer", true);
            go.Enabled = false;
            go.Click += delegate { Install(); };
            Add(go, 32, 352);
            Style(again, "Vérifier à nouveau", false);
            again.Click += delegate { Check(); };
            Add(again, 202, 352);
            Style(later, "Plus tard", false);
            later.Visible = update;
            later.Click += delegate { OpenApp = true; Close(); };
            Add(later, 398, 352);

            note.ForeColor = Theme.Soft;
            note.Size = new Size(536, 40);
            Add(note, 34, 404);
            log.Multiline = true;
            log.ReadOnly = true;
            log.ScrollBars = ScrollBars.Vertical;
            log.BorderStyle = BorderStyle.None;
            log.BackColor = Theme.Card;
            log.ForeColor = Theme.Soft;
            log.Font = new Font("Consolas", 8.5F);
            log.Size = new Size(536, 96);
            log.Visible = false;
            Add(log, 32, 448);

            Shown += delegate { Check(); };
            FormClosing += delegate(object s, FormClosingEventArgs e) { if (busy) e.Cancel = true; };
        }

        void Add(Control c, int x, int y) { c.Location = new Point(x, y); Controls.Add(c); }

        static void Style(Button b, string text, bool primary)
        {
            b.Text = text;
            b.Size = new Size(primary ? 158 : 170, 40);
            b.FlatStyle = FlatStyle.Flat;
            b.FlatAppearance.BorderSize = primary ? 0 : 1;
            b.FlatAppearance.BorderColor = Color.FromArgb(214, 196, 186);
            b.BackColor = primary ? Theme.Ink : Theme.Card;
            b.ForeColor = primary ? Theme.Paper : Theme.Ink;
            b.Font = new Font("Segoe UI Semibold", 10F);
            b.Cursor = Cursors.Hand;
        }

        void Mark(int i, bool ok, string text)
        {
            state[i].Text = (ok ? "✓ " : "") + text;
            state[i].ForeColor = ok ? Theme.Ok : Theme.Terra;
            get[i].Visible = !ok;
        }

        void Check()
        {
            go.Enabled = again.Enabled = false;
            for (int i = 0; i < 3; i++) { state[i].Text = "Vérification…"; state[i].ForeColor = Theme.Soft; get[i].Visible = false; }
            var t = new Thread(delegate()
            {
                string py = Machine.Python(), cl = Machine.Claude(), ts = Machine.Tailscale();
                if (IsDisposed) return;
                BeginInvoke(new MethodInvoker(delegate
                {
                    python = py != null;
                    claude = cl != null;
                    Mark(0, python, python ? py : "Introuvable. Pendant son installation, cochez « Add python.exe to PATH ».");
                    Mark(1, claude, claude ? cl : "Introuvable. Installez-le, puis connectez-vous une fois avec votre compte.");
                    bool net = !string.IsNullOrEmpty(ts);
                    Mark(2, net, net ? "Connecté : " + ts : ts == null ? "Facultatif : sans lui, l'application marche sur ce PC seulement." : "Installé : connectez-vous dans Tailscale.");
                    if (!net) state[2].ForeColor = Theme.Soft;
                    remote.Enabled = net;
                    remote.Checked = net;
                    go.Enabled = python;
                    again.Enabled = true;
                    note.Text = !python ? "Python est nécessaire pour installer." : !claude ? "Vous pouvez installer maintenant, et Claude Code ensuite." : "Tout est prêt. Aucun droit administrateur n'est demandé.";
                }));
            });
            t.IsBackground = true;
            t.Start();
        }

        void Install()
        {
            bool far = remote.Enabled && remote.Checked, auto = autostart.Checked;
            busy = true;
            go.Enabled = again.Enabled = later.Enabled = false;
            log.Visible = true;
            note.Text = "Installation en cours…";
            Action<string> write = delegate(string line)
            {
                if (IsHandleCreated) BeginInvoke(new MethodInvoker(delegate { log.AppendText(line + Environment.NewLine); }));
            };
            var t = new Thread(delegate()
            {
                string failed = null;
                try { Setup.Install(far, auto, true, write); }
                catch (Exception e) { failed = e.Message; }
                BeginInvoke(new MethodInvoker(delegate
                {
                    busy = false;
                    if (failed == null) { OpenApp = true; Close(); return; }
                    note.Text = "Échec : " + failed;
                    go.Enabled = again.Enabled = later.Enabled = true;
                }));
            });
            t.IsBackground = true;
            t.Start();
        }
    }

    // ------------------------------------------------------------------ la fenêtre de l'application
    sealed class AppForm : Form
    {
        readonly WebView2 web = new WebView2();
        readonly Label wait = new Label();
        const string Place = @"Software\ClaudyBot";

        public AppForm()
        {
            Text = "ClaudyBot";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Theme.Paper;
            MinimumSize = new Size(420, 600);
            StartPosition = FormStartPosition.CenterScreen;
            var area = Screen.PrimaryScreen.WorkingArea;
            Size = new Size(Math.Min(1360, area.Width - 60), Math.Min(900, area.Height - 40));
            Restore();
            wait.Text = "Ouverture de ClaudyBot…";
            wait.Dock = DockStyle.Fill;
            wait.TextAlign = ContentAlignment.MiddleCenter;
            wait.Font = new Font("Georgia", 16F);
            wait.ForeColor = Theme.Soft;
            web.Dock = DockStyle.Fill;
            web.Visible = false;
            web.DefaultBackgroundColor = Theme.Paper;
            Controls.Add(web);
            Controls.Add(wait);
            Shown += delegate { Start(); };
            FormClosing += delegate { Remember(); };
        }

        public void Surface()
        {
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Show();
            Activate();
        }

        void Restore()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(Place))
            {
                var v = k == null ? null : k.GetValue("Window") as string;
                if (v == null) return;
                var p = v.Split(',');
                int x, y, w, h;
                if (p.Length < 5 || !int.TryParse(p[0], out x) || !int.TryParse(p[1], out y) || !int.TryParse(p[2], out w) || !int.TryParse(p[3], out h)) return;
                var r = new Rectangle(x, y, w, h);
                foreach (var s in Screen.AllScreens)
                    if (s.WorkingArea.IntersectsWith(r))
                    {
                        StartPosition = FormStartPosition.Manual;
                        Bounds = r;
                        if (p[4] == "1") WindowState = FormWindowState.Maximized;
                        return;
                    }
            }
        }

        void Remember()
        {
            var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            using (var k = Registry.CurrentUser.CreateSubKey(Place))
                k.SetValue("Window", r.X + "," + r.Y + "," + r.Width + "," + r.Height + "," + (WindowState == FormWindowState.Maximized ? 1 : 0));
        }

        static string Loader()
        {
            string dir = Path.Combine(Path.GetTempPath(), "ClaudyBot-loader-" + Setup.Resource("version.txt"));
            string dll = Path.Combine(dir, "WebView2Loader.dll");
            Directory.CreateDirectory(dir);
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("WebView2Loader.dll"))
                if (!File.Exists(dll) || new FileInfo(dll).Length != s.Length)
                    using (var f = File.Create(dll)) s.CopyTo(f);
            return dir;
        }

        async void Start()
        {
            bool up = await System.Threading.Tasks.Task.Run(() => Setup.EnsureServer());
            if (IsDisposed) return;
            if (!up)
            {
                wait.Text = "Le serveur ClaudyBot ne répond pas.\nRelancez l'application ; sinon, voyez " + Path.Combine(Program.Root, @"state\errors.jsonl");
                return;
            }
            try
            {
                CoreWebView2Environment.SetLoaderDllFolderPath(Loader());
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Root, @"state\pcapp-webview2"), null);
                await web.EnsureCoreWebView2Async(env);
            }
            catch (Exception e)
            {
                wait.Text = "Le composant d'affichage de Windows (WebView2) est indisponible.\nL'application s'ouvre dans votre navigateur.\n\n" + e.Message;
                Process.Start(Setup.Url);
                return;
            }
            var core = web.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs a) { a.Handled = true; Outside(a.Uri); };
            core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs a)
            {
                if (!Local(a.Uri)) { a.Cancel = true; Outside(a.Uri); }
            };
            core.NavigationCompleted += delegate { web.Visible = true; wait.Visible = false; };
            core.Navigate(Setup.Url);
        }

        static bool Local(string uri)
        {
            Uri u;
            if (!Uri.TryCreate(uri, UriKind.Absolute, out u)) return false;
            if (u.Scheme == "about" || u.Scheme == "data" || u.Scheme == "blob") return true;
            return u.Host == "127.0.0.1" && u.Port == Setup.Port;
        }

        /// <summary>Les liens vers l'extérieur s'ouvrent dans le navigateur habituel, web seulement.</summary>
        static void Outside(string uri)
        {
            Uri u;
            if (Uri.TryCreate(uri, UriKind.Absolute, out u) && (u.Scheme == "https" || u.Scheme == "http")) Process.Start(u.AbsoluteUri);
        }
    }
}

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
using System.Web.Script.Serialization;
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
            bool uninstall = false, assistant = false, silent = false, far = false, auto = true, links = true, only = false;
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
                else if (args[i] == "--app-only") only = true;   // le serveur est déjà là : poser seulement le logiciel
                else if (args[i] == "--log" && i + 1 < args.Length) journal = args[++i];
                else if (args[i] == "--port" && i + 1 < args.Length) { int n; if (int.TryParse(args[++i], out n)) Setup.ForcedPort = n; }
            }
            Root = FindRoot(forced);
            if (uninstall) { Setup.Uninstall(); return; }
            if (silent)
            {
                Action<string> write = delegate(string line) { if (journal != null) lock (typeof(Program)) File.AppendAllText(journal, line + Environment.NewLine, Encoding.UTF8); };
                try { if (only) Setup.AddApp(links, write); else Setup.Install(far, auto, links, write); }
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

        /// <summary>Pose le logiciel à côté d'un serveur déjà installé, sans toucher à ce serveur.</summary>
        public static void AddApp(bool shortcuts, Action<string> log)
        {
            if (!Installed) throw new InvalidOperationException("aucun serveur ClaudyBot dans " + Program.Root + " : faites l'installation complète");
            string exe = CopySelf();
            if (shortcuts) { Shortcuts(exe); Register(exe); }
            log("Logiciel posé : " + exe);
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
    // ------------------------------------------------------------------ la barre de titre dessinée par ClaudyBot (2.26)
    /// <summary>Barre du haut : icône, nom, réduire, agrandir, fermer. Le reste de sa surface laisse passer la souris vers la
    /// fenêtre, qui la traite comme une barre de titre : déplacement, double-clic, ancrage de Windows et menu système restent.</summary>
    sealed class TitleBar : Control
    {
        public const int BaseHeight = 36;
        public int Hover = -1;          // 0 réduire, 1 agrandir, 2 fermer
        int pressed = -1;
        public bool Active = true;
        readonly bool canMax;
        Image logo;

        public TitleBar(bool canMaximize, Icon icon)
        {
            canMax = canMaximize;
            Dock = DockStyle.Top;
            Height = BaseHeight;
            BackColor = Theme.Paper;
            ForeColor = Theme.Ink;
            AccessibleName = "Barre de titre de ClaudyBot";
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            try { logo = new Icon(icon, 32, 32).ToBitmap(); } catch (ArgumentException) { logo = null; }
        }

        float Zoom { get { return Height / (float)BaseHeight; } }
        int Wide { get { return (int)Math.Round(46 * Zoom); } }

        public Rectangle Button(int i)
        {
            if (i == 1 && !canMax) return Rectangle.Empty;
            int fromRight = i == 2 ? 1 : i == 1 ? 2 : (canMax ? 3 : 2);
            return new Rectangle(Width - fromRight * Wide, 0, Wide, Height);
        }

        public int Hit(Point p)
        {
            for (int i = 0; i < 3; i++) if (Button(i).Contains(p)) return i;
            return -1;
        }

        public void Paintwork(Color back)
        {
            BackColor = back;
            ForeColor = back.GetBrightness() < 0.5f ? Color.FromArgb(241, 230, 222) : Theme.Ink;
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            float z = Zoom;
            g.Clear(BackColor);
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            Color ink = Active ? ForeColor : Color.FromArgb(130, ForeColor);
            float x = 12 * z;
            if (logo != null) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(logo, x, (Height - 18 * z) / 2, 18 * z, 18 * z); x += 26 * z; }
            using (var font = new Font("Georgia", 13F * z, GraphicsUnit.Pixel))
            using (var brush = new SolidBrush(ink))
                g.DrawString("ClaudyBot", font, brush, x, (Height - font.GetHeight(g)) / 2);
            bool maximized = FindForm() != null && FindForm().WindowState == FormWindowState.Maximized;
            for (int i = 0; i < 3; i++)
            {
                var r = Button(i);
                if (r.IsEmpty) continue;
                bool over = Hover == i;
                Color line = ink;
                if (over)
                {
                    Color fill = i == 2 ? Color.FromArgb(196, 43, 28) : Color.FromArgb(pressed == i ? 46 : 28, ForeColor);
                    using (var b = new SolidBrush(fill)) g.FillRectangle(b, r);
                    if (i == 2) line = Color.White;
                }
                float cx = r.X + r.Width / 2f, cy = r.Y + r.Height / 2f, h = 5 * z;
                using (var pen = new Pen(line, Math.Max(1f, 1.1f * z)))
                {
                    if (i == 0) g.DrawLine(pen, cx - h, cy, cx + h, cy);
                    else if (i == 2) { g.DrawLine(pen, cx - h, cy - h, cx + h, cy + h); g.DrawLine(pen, cx + h, cy - h, cx - h, cy + h); }
                    else if (!maximized) g.DrawRectangle(pen, cx - h, cy - h, 2 * h, 2 * h);
                    else
                    {
                        float d = 2.5f * z;
                        g.DrawRectangle(pen, cx - h, cy - h + d, 2 * h - d, 2 * h - d);
                        g.DrawLines(pen, new[] { new PointF(cx - h + d, cy - h + d), new PointF(cx - h + d, cy - h), new PointF(cx + h, cy - h), new PointF(cx + h, cy + h - d), new PointF(cx + h - d, cy + h - d) });
                    }
                }
            }
        }

        public void Press(int i) { pressed = i; Invalidate(); }
        public void Point_(int i) { if (Hover != i) { Hover = i; Invalidate(); } }
        public int Pressed { get { return pressed; } }

        public void Act(int i)
        {
            var form = FindForm();
            if (form == null) return;
            if (i == 0) form.WindowState = FormWindowState.Minimized;
            else if (i == 1) form.WindowState = form.WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
            else if (i == 2) form.Close();
        }

        protected override void OnMouseMove(MouseEventArgs e) { Point_(Hit(e.Location)); base.OnMouseMove(e); }
        protected override void OnMouseLeave(EventArgs e) { pressed = -1; Point_(-1); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) Press(Hit(e.Location)); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            int was = pressed;
            Press(-1);
            if (e.Button == MouseButtons.Left && was >= 0 && Hit(e.Location) == was) Act(was);
            base.OnMouseUp(e);
        }

        protected override void WndProc(ref Message m)
        {
            // hors des boutons (et sur « agrandir », pour le menu d'ancrage de Windows 11) : c'est à la fenêtre de répondre
            if (m.Msg == 0x84)
            {
                var p = PointToClient(new Point(unchecked((short)(long)m.LParam), unchecked((short)((long)m.LParam >> 16))));
                int i = Hit(p);
                var form = FindForm();
                bool edge = form != null && form.WindowState == FormWindowState.Normal && form.FormBorderStyle == FormBorderStyle.Sizable && p.Y < 6 * Zoom;
                if (i < 0 || i == 1 || (edge && i != 2)) { m.Result = (IntPtr)(-1); return; }
            }
            base.WndProc(ref m);
        }
    }

    /// <summary>Fenêtre sans la barre de titre de Windows : la zone cliente monte jusqu'en haut, les bords restent ceux du système
    /// (redimensionnement, ombre, coins arrondis, ancrage).</summary>
    class FramedForm : Form
    {
        protected TitleBar bar;

        [StructLayout(LayoutKind.Sequential)]
        struct RECT { public int Left, Top, Right, Bottom; }
        [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);

        protected void Frame(bool canMaximize)
        {
            bar = new TitleBar(canMaximize, Icon);
            Controls.Add(bar);
        }

        protected int Dpi
        {
            get { try { return (int)GetDpiForWindow(Handle); } catch (EntryPointNotFoundException) { return 96; } }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x0027);   // recalculer le cadre : taille, position et plan inchangés
        }

        // fenêtre à taille fixe : Windows Forms l'a calculée avec une barre de titre qui n'existe pas
        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            if (FormBorderStyle != FormBorderStyle.Sizable) Height -= SystemInformation.CaptionHeight + SystemInformation.FixedFrameBorderSize.Height;
        }

        protected override void OnActivated(EventArgs e) { if (bar != null) { bar.Active = true; bar.Invalidate(); } base.OnActivated(e); }
        protected override void OnDeactivate(EventArgs e) { if (bar != null) { bar.Active = false; bar.Invalidate(); } base.OnDeactivate(e); }
        // Windows Forms rajoute la hauteur d'une barre de titre qui n'existe pas au retour de l'état agrandi ou réduit :
        // on remet la taille d'avant.
        Size usual;
        FormWindowState was = FormWindowState.Normal;
        bool settling;

        protected override void OnResize(EventArgs e)
        {
            if (bar != null) bar.Invalidate();
            base.OnResize(e);
            var now = WindowState;
            if (now == FormWindowState.Normal && !settling)
            {
                if (was == FormWindowState.Normal) usual = Size;
                else if (!usual.IsEmpty && IsHandleCreated)
                {
                    settling = true;
                    BeginInvoke((Action)delegate { if (WindowState == FormWindowState.Normal) Size = usual; settling = false; });
                }
            }
            was = now;
        }

        protected override void WndProc(ref Message m)
        {
            const int NCCALCSIZE = 0x83, NCHITTEST = 0x84, NCMOUSEMOVE = 0xA0, NCLBUTTONDOWN = 0xA1, NCLBUTTONUP = 0xA2, NCMOUSELEAVE = 0x2A2;
            const int MAXBUTTON = 9, CAPTION = 2, CLIENT = 1;
            if (m.Msg == NCCALCSIZE && m.WParam != IntPtr.Zero)
            {
                var before = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
                base.WndProc(ref m);
                var after = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
                // agrandie, la fenêtre dépasse de l'écran de l'épaisseur du cadre : on la rend au contenu
                after.Top = before.Top + (WindowState == FormWindowState.Maximized ? GetSystemMetrics(33) + GetSystemMetrics(92) : 0);
                Marshal.StructureToPtr(after, m.LParam, false);
                return;
            }
            if (bar != null && bar.IsHandleCreated)
            {
                if (m.Msg == NCHITTEST)
                {
                    base.WndProc(ref m);
                    if ((int)m.Result != CLIENT) return;
                    var p = bar.PointToClient(new Point(unchecked((short)(long)m.LParam), unchecked((short)((long)m.LParam >> 16))));
                    if (p.Y >= bar.Height || p.Y < 0) return;
                    float z = bar.Height / (float)TitleBar.BaseHeight;
                    if (WindowState == FormWindowState.Normal && FormBorderStyle == FormBorderStyle.Sizable && p.Y < 6 * z && bar.Hit(p) != 2)
                    {
                        m.Result = (IntPtr)(p.X < 12 * z ? 13 : p.X > bar.Width - 12 * z ? 14 : 12);   // coin haut gauche, haut droit, haut
                        return;
                    }
                    m.Result = (IntPtr)(bar.Hit(p) == 1 ? MAXBUTTON : CAPTION);
                    return;
                }
                if (m.Msg == NCMOUSEMOVE) bar.Point_((long)m.WParam == MAXBUTTON ? 1 : -1);
                if (m.Msg == NCMOUSELEAVE) bar.Point_(-1);
                if ((m.Msg == NCLBUTTONDOWN || m.Msg == 0xA3) && (long)m.WParam == MAXBUTTON) { bar.Press(1); return; }
                if (m.Msg == NCLBUTTONUP && (long)m.WParam == MAXBUTTON) { bool was = bar.Pressed == 1; bar.Press(-1); if (was) bar.Act(1); return; }
            }
            base.WndProc(ref m);
        }
    }

    sealed class SetupForm : FramedForm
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
            ClientSize = new Size(600, 560 + TitleBar.BaseHeight);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Paper;
            ForeColor = Theme.Ink;
            Font = new Font("Segoe UI", 10F);

            Frame(false);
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

        void Add(Control c, int x, int y) { c.Location = new Point(x, y + TitleBar.BaseHeight); Controls.Add(c); }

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

    // ------------------------------------------------------------------ Copilote (2.26) : capture d'écran et barre d'appel
    static class Win
    {
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        public delegate bool EnumProc(IntPtr h, IntPtr l);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
        [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
        [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint modifiers, uint key);
        [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int ToUnicode(uint key, uint scan, byte[] state, StringBuilder to, int max, uint flags);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT r, int size);
        [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmGetWindowFlag(IntPtr h, int attribute, out int value, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attribute, ref int value, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmFlush();
        public const uint HiddenFromCapture = 0x11;
    }

    static class ScreenShot
    {
        // jamais montrés à Claude : gestionnaires de mots de passe, fenêtres de sécurité de Windows, banques
        static readonly Regex Secret = new Regex("^(keepass|keepassxc|1password|bitwarden|dashlane|lastpass|enpass|nordpass|protonpass|roboform|consent|credentialuibroker|lockapp|logonui)", RegexOptions.IgnoreCase);
        static readonly Regex SecretTitle = new Regex("mot de passe|password|passkey|clé d.accès|banque|\\bbank|paypal|sécurité windows|windows security|contrôle de compte|keepass|bitwarden|1password|gestionnaire d.identification|credential manager", RegexOptions.IgnoreCase);

        class Seen { public Rectangle Box; public string Title; public string App; public bool Overlay; }

        /// <summary>Les fenêtres visibles des autres programmes, de la plus haute à la plus basse.</summary>
        static List<Seen> Visible()
        {
            var list = new List<Seen>();
            uint mine = (uint)Process.GetCurrentProcess().Id;
            Win.EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (!Win.IsWindowVisible(h) || Win.IsIconic(h)) return true;
                int cloaked;
                if (Win.DwmGetWindowFlag(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
                if ((Win.GetWindowLong(h, -20) & 0x20) != 0) return true;   // calque traversé par la souris : ne couvre rien
                uint pid;
                Win.GetWindowThreadProcessId(h, out pid);
                if (pid == mine) return true;
                Win.RECT r;
                if (Win.DwmGetWindowAttribute(h, 9, out r, 16) != 0 && !Win.GetWindowRect(h, out r)) return true;
                if (r.Right - r.Left < 8 || r.Bottom - r.Top < 8) return true;
                var s = new StringBuilder(512);
                Win.GetWindowText(h, s, s.Capacity);
                string app = "";
                try { using (var p = Process.GetProcessById((int)pid)) app = p.ProcessName; }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
                list.Add(new Seen { Box = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom), Title = s.ToString(), App = app, Overlay = (Win.GetWindowLong(h, -20) & 0x88) != 0 });
                return true;
            }, IntPtr.Zero);
            return list;
        }

        /// <summary>L'écran sur lequel la personne travaille : la fenêtre active, sinon la première derrière ClaudyBot
        /// (les petits outils posés toujours devant ne comptent pas).</summary>
        static Screen Pick(List<Seen> seen)
        {
            var front = Win.GetForegroundWindow();
            uint pid;
            Win.GetWindowThreadProcessId(front, out pid);
            if (front != IntPtr.Zero && pid != (uint)Process.GetCurrentProcess().Id) return Screen.FromHandle(front);
            foreach (var w in seen)
                if (!w.Overlay && w.Title.Length > 0 && w.App != "explorer" && w.Box.Width > 200 && w.Box.Height > 150) return Screen.FromRectangle(w.Box);
            return Screen.FromPoint(Cursor.Position);
        }

        public static byte[] Take(out int masked)
        {
            masked = 0;
            var seen = Visible();
            var area = Pick(seen).Bounds;
            using (var shot = new Bitmap(area.Width, area.Height, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(shot))
                {
                    g.CopyFromScreen(area.Location, Point.Empty, area.Size);
                    using (var covered = new Region(Rectangle.Empty))
                    using (var black = new SolidBrush(Color.Black))
                        foreach (var w in seen)
                        {
                            var box = Rectangle.Intersect(w.Box, area);
                            if (box.IsEmpty) continue;
                            if (Secret.IsMatch(w.App) || SecretTitle.IsMatch(w.Title))
                                using (var part = new Region(box))
                                {
                                    part.Exclude(covered);   // seulement ce qui se voit
                                    if (!part.IsEmpty(g))
                                    {
                                        part.Translate(-area.X, -area.Y);
                                        g.FillRegion(black, part);
                                        masked++;
                                    }
                                }
                            covered.Union(box);
                        }
                }
                double f = Math.Min(1.0, 1920.0 / Math.Max(area.Width, area.Height));
                using (var small = new Bitmap(shot, new Size((int)(area.Width * f), (int)(area.Height * f))))
                using (var bytes = new MemoryStream())
                {
                    var jpeg = Array.Find(System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
                    var quality = new System.Drawing.Imaging.EncoderParameters(1);
                    quality.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 86L);
                    small.Save(bytes, jpeg, quality);
                    return bytes.ToArray();
                }
            }
        }
    }

    /// <summary>Un bouton rond de la barre d'appel, dessiné ; un vrai bouton pour l'accessibilité.</summary>
    sealed class BarButton : Button
    {
        public readonly string Code;
        public bool On, Off;
        bool hover;

        public BarButton(string code, string name)
        {
            Code = code;
            AccessibleName = name;
            Text = "";
            Name = "bar-" + code;
            TabStop = false;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            SetStyle(ControlStyles.Selectable, false);
            Cursor = Cursors.Hand;
        }

        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(Parent.BackColor);
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            var cream = Color.FromArgb(246, 236, 228);
            Color fill = Code == "end" ? Color.FromArgb(hover ? 216 : 199, hover ? 88 : 72, 54)
                : Off ? Color.FromArgb(86, 40, 32) : On ? cream : Color.FromArgb(hover ? 40 : 0, 255, 255, 255);
            Color ink = Code == "end" ? Color.White : Off ? Color.FromArgb(240, 138, 116) : On ? Theme.Ink : cream;
            float side = Math.Min(Width, Height) - 2;
            using (var b = new SolidBrush(fill)) g.FillEllipse(b, (Width - side) / 2, (Height - side) / 2, side, side);
            float k = side / 38f;
            g.TranslateTransform(Width / 2f - 10 * k, Height / 2f - 10 * k);
            g.ScaleTransform(k, k);
            using (var p = new Pen(ink, 1.6f))
            {
                p.StartCap = p.EndCap = System.Drawing.Drawing2D.LineCap.Round;
                p.LineJoin = System.Drawing.Drawing2D.LineJoin.Round;
                Draw(g, p);
            }
        }

        void Draw(Graphics g, Pen p)
        {
            switch (Code)
            {
                case "mute":
                    g.DrawArc(p, 7.5f, 2, 5, 5, 180, 180); g.DrawLine(p, 7.5f, 4.5f, 7.5f, 9.5f); g.DrawLine(p, 12.5f, 4.5f, 12.5f, 9.5f); g.DrawArc(p, 7.5f, 7, 5, 5, 0, 180);
                    g.DrawArc(p, 4.5f, 4, 11, 11, 15, 150); g.DrawLine(p, 10, 15, 10, 18);
                    if (Off) g.DrawLine(p, 3.5f, 3, 16.5f, 17);
                    break;
                case "notes":
                    g.DrawPolygon(p, new[] { new PointF(3.5f, 16.5f), new PointF(4.5f, 12.5f), new PointF(13.5f, 3.5f), new PointF(16.5f, 6.5f), new PointF(7.5f, 15.5f) });
                    g.DrawLine(p, 11.5f, 5.5f, 14.5f, 8.5f);
                    break;
                case "shot":
                    g.DrawLines(p, new[] { new PointF(2.5f, 6), new PointF(6, 6), new PointF(7.5f, 3.5f), new PointF(12.5f, 3.5f), new PointF(14, 6), new PointF(17.5f, 6), new PointF(17.5f, 16.5f), new PointF(2.5f, 16.5f), new PointF(2.5f, 6) });
                    g.DrawEllipse(p, 7, 8, 6, 6);
                    break;
                case "screen":
                    g.DrawRectangle(p, 2.5f, 3.5f, 15, 10); g.DrawLine(p, 10, 13.5f, 10, 16.5f); g.DrawLine(p, 6.5f, 16.5f, 13.5f, 16.5f);
                    break;
                case "app":
                    g.DrawLines(p, new[] { new PointF(8.5f, 4), new PointF(4, 4), new PointF(4, 16), new PointF(16, 16), new PointF(16, 11.5f) });
                    g.DrawLine(p, 10, 10, 16, 4); g.DrawLines(p, new[] { new PointF(11.5f, 4), new PointF(16, 4), new PointF(16, 8.5f) });
                    break;
                case "min":
                    g.DrawLines(p, new[] { new PointF(5, 8), new PointF(10, 13), new PointF(15, 8) });
                    break;
                case "end":
                    g.DrawBezier(p, 2.5f, 12, 6, 7, 14, 7, 17.5f, 12);
                    g.DrawLine(p, 2.5f, 12, 5, 13.8f); g.DrawLine(p, 17.5f, 12, 15, 13.8f);
                    g.DrawLine(p, 5, 13.8f, 6.8f, 10); g.DrawLine(p, 15, 13.8f, 13.2f, 10);
                    break;
            }
        }
    }

    /// <summary>La barre de l'appel, au-dessus des autres fenêtres : elle ne prend jamais le clavier et n'apparaît pas sur les captures.</summary>
    /// <summary>Ce que la barre montre en plus : la réponse de Claude, le passage noté, une erreur ou une demande d'accord.</summary>
    sealed class CallCard : Form
    {
        public event Action<string> Pressed;
        readonly Label text = new Label();
        readonly Button yes = new Button(), no = new Button();

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80 | 0x8; return p; }
        }

        public CallCard()
        {
            Text = "ClaudyBot, réponse";
            Name = "ClaudyBotCallCard";
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(51, 37, 30);
            AutoScaleMode = AutoScaleMode.None;
            text.Name = "card-text";
            text.AutoSize = true;
            text.UseMnemonic = false;
            text.Font = new Font("Segoe UI", 9.5f);
            text.Click += delegate { Hide(); };
            Controls.Add(text);
            Choice(no, "Refuser", "deny", Color.FromArgb(74, 58, 50));
            Choice(yes, "Autoriser", "allow", Color.FromArgb(79, 122, 74));
        }

        void Choice(Button b, string label, string code, Color fill)
        {
            b.Text = label;
            b.Name = "card-" + code;
            b.FlatStyle = FlatStyle.Flat;
            b.FlatAppearance.BorderSize = 0;
            b.BackColor = fill;
            b.ForeColor = Color.White;
            b.Font = text.Font;
            b.TabStop = false;
            b.Cursor = Cursors.Hand;
            b.Click += delegate { if (Pressed != null) Pressed(code); };
            Controls.Add(b);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int round = 2;
            Win.DwmSetWindowAttribute(Handle, 33, ref round, 4);
            Win.SetWindowDisplayAffinity(Handle, Win.HiddenFromCapture);
        }

        /// <summary>Met le texte à la largeur de la barre et calcule la hauteur.</summary>
        public void Fill(string words, bool error, bool ask, int width, float scale)
        {
            Func<int, int> px = v => (int)Math.Round(v * scale);
            text.MaximumSize = new Size(width - px(28), px(150));
            text.Text = words;
            text.ForeColor = error ? Color.FromArgb(247, 180, 164) : Color.FromArgb(244, 235, 228);
            text.Location = new Point(px(14), px(10));
            int h = text.PreferredHeight > px(150) ? px(150) : text.PreferredHeight;
            h += px(20);
            no.Visible = yes.Visible = ask;
            if (ask)
            {
                int w = (width - px(36)) / 2;
                no.SetBounds(px(14), h, w, px(32));
                yes.SetBounds(px(22) + w, h, w, px(32));
                h += px(42);
            }
            Size = new Size(width, h);
        }
    }

    sealed class CallBar : Form
    {
        public event Action<string> Pressed;
        readonly CallCard card = new CallCard();
        readonly System.Windows.Forms.Timer fade = new System.Windows.Forms.Timer();
        bool folded, reading;
        long cardSeen = -1;
        string question = "";
        Point from;
        readonly List<BarButton> buttons = new List<BarButton>();
        readonly System.Windows.Forms.Timer frames = new System.Windows.Forms.Timer();
        readonly ToolTip tips = new ToolTip();
        string title = "Claude", status = "", mood = "listen";
        bool muted;
        long since;
        float level, shown, phase;
        float scale = 1;
        Point grab;
        const string Place = @"Software\ClaudyBot";

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80 | 0x8; return p; }
        }

        public CallBar()
        {
            Text = "ClaudyBot, appel en cours";
            Name = "ClaudyBotCallBar";
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(31, 21, 16);
            DoubleBuffered = true;
            AutoScaleMode = AutoScaleMode.None;
            using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;
            Add("mute", "Couper le micro (Ctrl+Alt+M)");
            Add("notes", "Mode Notes (Ctrl+Alt+N)");
            Add("shot", "Capture d'écran (Ctrl+Alt+S)");
            Add("screen", "Partager l'écran");
            Add("app", "Ouvrir ClaudyBot");
            Add("end", "Raccrocher");
            Add("min", "Réduire la barre");
            Size = new Size(S(476), S(58));
            for (int i = 0; i < buttons.Count; i++)
            {
                buttons[i].Size = new Size(S(i == 6 ? 24 : 42), S(42));
                buttons[i].Location = new Point(S(184) + i * S(42) + (i >= 5 ? S(4) : 0) + (i == 6 ? S(2) : 0), S(8));
            }
            card.Pressed += delegate(string code) { if (Pressed != null) Pressed(code); };
            fade.Tick += delegate { fade.Stop(); reading = false; Place_(); };
            LocationChanged += delegate { Place_(); };
            frames.Interval = 60;
            frames.Tick += delegate
            {
                phase += 0.35f;
                shown += ((mood == "listen" && !muted ? level : 0) - shown) * 0.35f;
                level *= 0.86f;
                Invalidate(new Rectangle(0, 0, S(182), Height));
            };
            MouseDown += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) { grab = e.Location; from = Location; } };
            MouseMove += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) Location = new Point(Left + e.X - grab.X, Top + e.Y - grab.Y); };
            MouseUp += delegate(object s, MouseEventArgs e)
            {
                // réduite : un clic sans déplacement la rouvre
                if (folded && e.Button == MouseButtons.Left && Math.Abs(Left - from.X) + Math.Abs(Top - from.Y) < S(5)) Fold(false);
                else Keep();
            };
            VisibleChanged += delegate { frames.Enabled = Visible; Place_(); };
            Put();
        }

        int S(int v) { return (int)Math.Round(v * scale); }

        /// <summary>Réduite pour les jeux : il ne reste que l'onde du micro.</summary>
        void Fold(bool mini)
        {
            folded = mini;
            foreach (var b in buttons) b.Visible = !mini;
            Size = new Size(mini ? S(48) : S(476), S(58));
            var area = Screen.FromControl(this).WorkingArea;
            if (Right > area.Right) Left = area.Right - Width;
            Place_();
            Invalidate();
        }

        /// <summary>Le texte se pose au-dessus de la barre, ou dessous quand elle est tout en haut.</summary>
        void Place_()
        {
            bool show = Visible && (question.Length > 0 || (reading && !folded));
            if (show)
            {
                var area = Screen.FromControl(this).WorkingArea;
                int x = Math.Max(area.Left, Math.Min(Left, area.Right - card.Width));
                int y = Top - card.Height - S(6);
                if (y < area.Top) y = Bottom + S(6);
                card.Location = new Point(x, y);
            }
            if (card.Visible != show) card.Visible = show;
        }

        /// <summary>Un nouveau texte (numéroté par la page) ou une demande d'accord.</summary>
        public void Say(long n, string kind, string words, string ask)
        {
            bool asked = ask.Length > 0, was = question.Length > 0;
            question = ask;
            if (asked)
            {
                fade.Stop();
                reading = false;
                card.Fill(ask, false, true, S(476), scale);
            }
            else if (n != cardSeen && words.Length > 0)
            {
                cardSeen = n;
                string lead = kind == "note" ? "Noté : " : kind == "me" ? "Vous : " : "";
                card.Fill(lead + words, kind == "err", false, S(476), scale);
                reading = true;
                fade.Stop();
                fade.Interval = kind == "reply" ? Math.Min(45000, 8000 + words.Length * 70) : 7000;
                fade.Start();
            }
            else if (was) reading = false;
            Place_();
        }

        void Add(string code, string name)
        {
            var b = new BarButton(code, name);
            b.Click += delegate { if (code == "min") Fold(true); else if (Pressed != null) Pressed(code); };
            tips.SetToolTip(b, name);
            buttons.Add(b);
            Controls.Add(b);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int round = 2;
            Win.DwmSetWindowAttribute(Handle, 33, ref round, 4);   // coins arrondis (Windows 11)
            Win.SetWindowDisplayAffinity(Handle, Win.HiddenFromCapture);
        }

        void Put()
        {
            var area = Screen.PrimaryScreen.WorkingArea;
            var at = new Point(area.Left + (area.Width - Width) / 2, area.Bottom - Height - S(18));
            using (var k = Registry.CurrentUser.OpenSubKey(Place))
            {
                var v = k == null ? null : k.GetValue("CallBar") as string;
                var p = v == null ? null : v.Split(',');
                int x, y;
                if (p != null && p.Length == 2 && int.TryParse(p[0], out x) && int.TryParse(p[1], out y))
                    foreach (var s in Screen.AllScreens)
                        if (s.WorkingArea.Contains(new Rectangle(x, y, Width, Height))) at = new Point(x, y);
            }
            Location = at;
        }

        void Keep()
        {
            using (var k = Registry.CurrentUser.CreateSubKey(Place)) k.SetValue("CallBar", Left + "," + Top);
        }

        public void Update(string name, string text, string state, bool mute, bool notes, bool share, long start)
        {
            title = name; status = text; mood = state; muted = mute; since = start;
            foreach (var b in buttons)
            {
                if (b.Code == "mute") { b.Off = mute; b.AccessibleName = (mute ? "Rouvrir le micro" : "Couper le micro") + " (Ctrl+Alt+M)"; tips.SetToolTip(b, b.AccessibleName); }
                if (b.Code == "notes") b.On = notes;
                if (b.Code == "screen") { b.On = share; b.AccessibleName = share ? "Arrêter le partage d'écran" : "Partager l'écran"; tips.SetToolTip(b, b.AccessibleName); }
                b.Invalidate();
            }
            Invalidate();
        }

        public void Hear(float v) { level = Math.Max(level, Math.Max(0, Math.Min(1, v))); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            var dot = muted ? Color.FromArgb(240, 138, 116) : mood == "speak" ? Color.FromArgb(246, 178, 127) : mood == "work" || mood == "think" ? Color.FromArgb(232, 178, 90) : Color.FromArgb(153, 171, 123);
            using (var b = new SolidBrush(dot))
                for (int i = 0; i < 4; i++)
                {
                    float wave = muted ? 0 : mood == "speak" ? (float)Math.Abs(Math.Sin(phase + i * 0.9)) : mood == "listen" ? shown * (0.55f + 0.45f * (float)Math.Abs(Math.Sin(phase * 1.4 + i))) : (float)Math.Max(0, Math.Sin(phase - i * 0.8)) * 0.45f;
                    float h = S(5) + wave * S(24), x = S(14) + i * S(7);
                    using (var path = new System.Drawing.Drawing2D.GraphicsPath())
                    {
                        float w = S(4), y = Height / 2f - h / 2;
                        path.AddArc(x, y, w, w, 180, 180);
                        path.AddArc(x, y + h - w, w, w, 0, 180);
                        path.CloseFigure();
                        g.FillPath(b, path);
                    }
                }
            long s = Math.Max(0, (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds - since) / 1000;
            if (folded) return;
            using (var bold = new Font("Segoe UI", 9.5f, FontStyle.Bold))
            using (var small = new Font("Segoe UI", 8.5f))
            using (var cream = new SolidBrush(Color.FromArgb(246, 236, 228)))
            using (var soft = new SolidBrush(Color.FromArgb(176, 156, 144)))
            using (var cut = new StringFormat { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
            {
                string clock = (s / 60) + ":" + (s % 60).ToString("00");
                float wide = g.MeasureString(clock, small).Width;
                g.DrawString(title, bold, cream, new RectangleF(S(46), S(11), S(136) - wide, S(20)), cut);
                g.DrawString(clock, small, soft, S(182) - wide, S(12));
                g.DrawString(status, small, soft, new RectangleF(S(46), S(30), S(136), S(18)), cut);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { frames.Dispose(); fade.Dispose(); card.Dispose(); tips.Dispose(); }
            base.Dispose(disposing);
        }
    }

    // ------------------------------------------------------------------ la fenêtre de l'application
    sealed class AppForm : FramedForm
    {
        readonly WebView2 web = new WebView2();
        readonly Label wait = new Label();
        const string Place = @"Software\ClaudyBot";
        // Copilote : l'appel annoncé par la page, la barre hors de la fenêtre, les raccourcis le temps de l'appel
        CallBar callBar;
        bool calling, capturing, wasSmall;
        IntPtr behind = IntPtr.Zero;   // la fenêtre où l'on était au moment d'une capture
        NotifyIcon tray;
        readonly System.Windows.Forms.Timer follow = new System.Windows.Forms.Timer();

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
            Frame(true);
            Shown += delegate { Start(); };
            FormClosing += delegate { Remember(); EndCall(); };
            follow.Interval = 300;
            follow.Tick += delegate { SyncBar(); };
            tray = new NotifyIcon { Icon = Icon, Text = "ClaudyBot", Visible = true };
            var menu = new ContextMenuStrip();
            menu.Items.Add("Ouvrir ClaudyBot", null, delegate { Surface(); });
            menu.Items.Add("Copilote (Ctrl+Alt+C)", null, delegate { Hot("copilot"); });
            menu.Items.Add("Note vocale (Ctrl+Alt+N)", null, delegate { Hot("note"); });
            menu.Items.Add("-");
            menu.Items.Add("Quitter", null, delegate { Close(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { Surface(); };
            FormClosed += delegate { tray.Visible = false; tray.Dispose(); };
        }

        void Script(object message)
        {
            if (IsDisposed || web.CoreWebView2 == null) return;
            var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            web.CoreWebView2.ExecuteScriptAsync("window.__cbHost&&window.__cbHost(" + json.Serialize(message) + ")");
        }

        void Bar(string action) { Script(new Dictionary<string, object> { { "t", "bar" }, { "a", action } }); }

        void SyncBar()
        {
            if (!calling || callBar == null) return;
            bool front = Win.GetForegroundWindow() == Handle && WindowState != FormWindowState.Minimized;
            if (front == callBar.Visible) callBar.Visible = !front;
        }

        void Call(string text)
        {
            Dictionary<string, object> m;
            try { m = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text); }
            catch (ArgumentException) { return; }
            catch (InvalidOperationException) { return; }
            object v;
            if (m == null || !m.TryGetValue("on", out v) || !(v is bool)) return;
            if (!(bool)v) { EndCall(); return; }
            if (callBar == null)
            {
                callBar = new CallBar();
                callBar.Pressed += delegate(string code) { if (code == "app") Surface(); else Bar(code); };
            }
            if (!calling)
            {
                calling = true;
                // Ctrl+Alt+M et S : seulement pendant l'appel ; un raccourci déjà pris par un autre programme reste au sien
                Take(1, 'M');
                Take(3, 'S');
                follow.Start();
            }
            Func<string, string> str = key => { object o; return m.TryGetValue(key, out o) && o != null ? o.ToString() : ""; };
            Func<string, bool> yes = key => { object o; return m.TryGetValue(key, out o) && o is bool && (bool)o; };
            long t0;
            long.TryParse(str("t0"), out t0);
            callBar.Update(str("name"), str("text"), str("state"), yes("muted"), yes("notes"), yes("share"), t0);
            object raw;
            var note = m.TryGetValue("card", out raw) ? raw as Dictionary<string, object> : null;
            long n = -1;
            string kind = "", words = "";
            if (note != null)
            {
                object o;
                if (note.TryGetValue("n", out o) && o != null) long.TryParse(o.ToString(), out n);
                if (note.TryGetValue("k", out o) && o != null) kind = o.ToString();
                if (note.TryGetValue("t", out o) && o != null) words = o.ToString();
            }
            callBar.Say(n, kind, words, str("ask"));
            SyncBar();
        }

        const uint Chord = 0x4000 | 0x2 | 0x1;   // Ctrl+Alt, sans répétition

        /// <summary>Ctrl+Alt+lettre, sauf si ce clavier s'en sert pour écrire (AltGr).</summary>
        void Take(int id, char key)
        {
            var state = new byte[256];
            state[0x11] = state[0x12] = 0x80;
            if (Win.ToUnicode(key, Win.MapVirtualKey(key, 0), state, new StringBuilder(8), 8, 4) == 0) Win.RegisterHotKey(Handle, id, Chord, key);
        }

        // Ctrl+Alt+C et N : tant que ClaudyBot est ouvert, depuis n'importe quel programme
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Take(2, 'N');
            Take(4, 'C');
        }

        protected override void OnHandleDestroyed(EventArgs e)
        {
            Win.UnregisterHotKey(Handle, 2);
            Win.UnregisterHotKey(Handle, 4);
            base.OnHandleDestroyed(e);
        }

        bool Front { get { return Win.GetForegroundWindow() == Handle && WindowState != FormWindowState.Minimized; } }

        /// <summary>Copilote ou note demandés par un raccourci ou par l'icône près de l'horloge.</summary>
        void Hot(string mode)
        {
            if (!calling) { Script(new Dictionary<string, object> { { "t", "start" }, { "mode", mode } }); return; }
            if (mode == "note") Bar("notes");
            else if (Front) GoAway();
            else Surface();
        }

        void GoAway() { WindowState = FormWindowState.Minimized; }

        void Mark()
        {
            var now = Win.GetForegroundWindow();
            behind = now == Handle ? IntPtr.Zero : now;
            wasSmall = WindowState == FormWindowState.Minimized;
        }

        /// <summary>Après l'éditeur de capture : on rend la place au programme d'avant.</summary>
        void Return()
        {
            var to = behind;
            behind = IntPtr.Zero;
            if (to == IntPtr.Zero || !Win.IsWindow(to)) return;
            if (Win.IsIconic(to)) Win.ShowWindow(to, 9);
            Win.SetForegroundWindow(to);
            if (wasSmall) Win.ShowWindow(Handle, 7);   // réduite comme avant, sans voler la place
        }

        void EndCall()
        {
            if (!calling && callBar == null) return;
            calling = false;
            follow.Stop();
            Win.UnregisterHotKey(Handle, 1);
            Win.UnregisterHotKey(Handle, 3);
            if (callBar != null) { callBar.Dispose(); callBar = null; }
        }

        /// <summary>Une capture demandée par la page : ClaudyBot en est exclu le temps de la prise.</summary>
        void Shot(string id)
        {
            if (!Regex.IsMatch(id, "^[A-Za-z0-9-]{1,40}$")) return;
            var answer = new Dictionary<string, object> { { "t", "shot" }, { "id", id } };
            if (capturing) { answer["error"] = "Une capture est déjà en cours."; Script(answer); return; }
            capturing = true;
            try
            {
                bool hidden = Win.SetWindowDisplayAffinity(Handle, Win.HiddenFromCapture);
                if (hidden) { Win.DwmFlush(); Thread.Sleep(70); Win.DwmFlush(); }
                try
                {
                    int masked;
                    answer["data"] = Convert.ToBase64String(ScreenShot.Take(out masked));
                    answer["mime"] = "image/jpeg";
                    answer["masked"] = masked;
                }
                finally { if (hidden) Win.SetWindowDisplayAffinity(Handle, 0); }
            }
            catch (System.ComponentModel.Win32Exception) { answer["error"] = "Windows refuse la capture (écran verrouillé ?)."; }
            catch (ExternalException) { answer["error"] = "Capture impossible."; }
            finally { capturing = false; }
            Script(answer);
        }

        void Tint(Color c)
        {
            BackColor = c;
            wait.BackColor = c;
            bar.Paintwork(c);
        }

        protected override void OnShown(EventArgs e)
        {
            Fit();
            base.OnShown(e);
        }

        void Fit() { bar.Height = (int)Math.Round(TitleBar.BaseHeight * Dpi / 96.0); }

        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            if (m.Msg == 0x02E0 && bar != null) Fit();   // autre écran, autre échelle
            if (m.Msg == 0x0312)
            {
                int id = (int)m.WParam;
                if (id == 4) Hot("copilot");
                else if (id == 2) Hot("note");
                else if (calling) Bar(id == 1 ? "mute" : "shot");
            }
        }

        public void Surface()
        {
            if (WindowState == FormWindowState.Minimized) Win.ShowWindow(Handle, 9);   // retrouve la taille d'avant, agrandie comprise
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
                // pendant un appel la fenêtre est réduite : la page ne doit pas s'endormir
                var calm = new CoreWebView2EnvironmentOptions("--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows");
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Root, @"state\pcapp-webview2"), calm);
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
            // la page de ClaudyBot, et elle seule : couleur de la barre de titre, et pendant un appel capture et barre flottante
            core.WebMessageReceived += delegate(object s, CoreWebView2WebMessageReceivedEventArgs a)
            {
                if (!Local(a.Source)) return;
                string text;
                try { text = a.TryGetWebMessageAsString(); } catch (ArgumentException) { return; }
                text = text ?? "";
                if (Page(a.Source))
                {
                    float heard;
                    if (text.StartsWith("shot:")) { Shot(text.Substring(5)); return; }
                    if (text.StartsWith("call:") && text.Length < 4000) { Call(text.Substring(5)); return; }
                    if (text.StartsWith("lvl:") && float.TryParse(text.Substring(4), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out heard)) { if (callBar != null) callBar.Hear(heard); return; }
                    if (text == "front") { Surface(); return; }
                    if (text == "leave") { GoAway(); return; }
                    if (text == "mark") { Mark(); return; }
                    if (text == "back") { Return(); return; }
                }
                var hit = Regex.Match(text, "^bar:#([0-9a-fA-F]{6})$");
                if (hit.Success) Tint(Color.FromArgb(unchecked((int)(0xFF000000u | Convert.ToUInt32(hit.Groups[1].Value, 16)))));
            };
            await core.AddScriptToExecuteOnDocumentCreatedAsync("if(location.hostname==='127.0.0.1')window.__cbHostVersion=227;");
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                "addEventListener('DOMContentLoaded',()=>{const m=document.querySelector('meta[name=\"theme-color\"]');if(!m||!window.chrome.webview)return;"
                + "const s=()=>window.chrome.webview.postMessage('bar:'+m.content);new MutationObserver(s).observe(m,{attributes:true});s();});");
            core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs a) { a.Handled = true; Outside(a.Uri); };
            core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs a)
            {
                if (!Local(a.Uri)) { a.Cancel = true; Outside(a.Uri); }
                else EndCall();   // page rechargée : l'appel n'existe plus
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

        static bool Page(string uri)
        {
            Uri u;
            return Uri.TryCreate(uri, UriKind.Absolute, out u) && u.Scheme == "http" && u.Host == "127.0.0.1" && u.Port == Setup.Port;
        }

        /// <summary>Les liens vers l'extérieur s'ouvrent dans le navigateur habituel, web seulement.</summary>
        static void Outside(string uri)
        {
            Uri u;
            if (Uri.TryCreate(uri, UriKind.Absolute, out u) && (u.Scheme == "https" || u.Scheme == "http")) Process.Start(u.AbsoluteUri);
        }
    }
}

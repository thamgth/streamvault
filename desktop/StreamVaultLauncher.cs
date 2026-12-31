using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Sockets;
using System.Threading;
using System.Windows.Forms;

namespace StreamVaultApp
{
    static class Program
    {
        private static Process nodeProcess;
        private static NotifyIcon trayIcon;
        private static readonly int AppPort = 3847;
        private static readonly string AppUrl = "http://127.0.0.1:3847";
        private static string AppDir;
        private static bool exiting = false;

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            AppDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            bool createdNew;
            using (var mutex = new Mutex(true, "StreamVault_Local_Desktop_App_Mutex", out createdNew))
            {
                if (!createdNew)
                {
                    OpenAppWindow(AppUrl);
                    return;
                }

                string serverJs = Path.Combine(AppDir, "server.js");
                if (!File.Exists(serverJs))
                {
                    MessageBox.Show(
                        "Impossible de trouver server.js dans :\n" + AppDir +
                        "\n\nAssurez-vous de laisser StreamVault.exe dans son dossier d'origine.",
                        "StreamVault",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }

                string nodePath = FindNodeExecutable();
                if (nodePath == null)
                {
                    var res = MessageBox.Show(
                        "Node.js est requis pour exécuter StreamVault.\n\nVoulez-vous ouvrir la page officielle nodejs.org pour l'installer ?",
                        "StreamVault — Node.js manquant",
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Warning
                    );
                    if (res == DialogResult.Yes)
                    {
                        Process.Start(new ProcessStartInfo("https://nodejs.org/") { UseShellExecute = true });
                    }
                    return;
                }

                if (!IsPortListening(AppPort))
                {
                    if (!StartNodeServer(nodePath, serverJs))
                    {
                        return;
                    }
                    WaitForServerReady(AppPort, 8000);
                }

                SetupTrayIcon();
                OpenAppWindow(AppUrl);

                Application.ApplicationExit += (s, e) => Cleanup();
                Application.Run();
            }
        }

        private static string FindNodeExecutable()
        {
            string bundled = Path.Combine(AppDir, "bin", "node.exe");
            if (File.Exists(bundled)) return bundled;

            string[] common = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe")
            };
            foreach (string c in common)
            {
                if (File.Exists(c)) return c;
            }

            try
            {
                string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
                foreach (string dir in pathEnv.Split(';'))
                {
                    if (string.IsNullOrWhiteSpace(dir)) continue;
                    string candidate = Path.Combine(dir.Trim(), "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
            }
            catch { }

            return null;
        }

        private static bool StartNodeServer(string nodePath, string serverJs)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = nodePath,
                    Arguments = "\"" + serverJs + "\"",
                    WorkingDirectory = AppDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                psi.EnvironmentVariables["PORT"] = AppPort.ToString();
                nodeProcess = Process.Start(psi);
                return nodeProcess != null;
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Impossible de démarrer le serveur local StreamVault :\n" + ex.Message,
                    "StreamVault",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return false;
            }
        }

        private static bool IsPortListening(int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var result = client.BeginConnect("127.0.0.1", port, null, null);
                    bool ok = result.AsyncWaitHandle.WaitOne(TimeSpan.FromMilliseconds(250));
                    if (!ok) return false;
                    client.EndConnect(result);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void WaitForServerReady(int port, int maxMs)
        {
            int waited = 0;
            while (waited < maxMs)
            {
                if (IsPortListening(port)) return;
                Thread.Sleep(120);
                waited += 120;
            }
        }

        private static void SetupTrayIcon()
        {
            Icon appIcon = null;
            try
            {
                appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }

            var menu = new ContextMenuStrip();
            var openItem = new ToolStripMenuItem("Ouvrir StreamVault");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += (s, e) => OpenAppWindow(AppUrl);

            var folderItem = new ToolStripMenuItem("Ouvrir le dossier de téléchargements");
            folderItem.Click += (s, e) => OpenDownloadsFolder();

            var quitItem = new ToolStripMenuItem("Quitter StreamVault");
            quitItem.Click += (s, e) => ExitApp();

            menu.Items.Add(openItem);
            menu.Items.Add(folderItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(quitItem);

            trayIcon = new NotifyIcon
            {
                Icon = appIcon ?? SystemIcons.Application,
                Text = "StreamVault — Extracteur vidéo local",
                ContextMenuStrip = menu,
                Visible = true
            };
            trayIcon.DoubleClick += (s, e) => OpenAppWindow(AppUrl);
            trayIcon.ShowBalloonTip(
                2200,
                "StreamVault est prêt",
                "Accessible dans votre fenêtre dédiée ou depuis cette icône.",
                ToolTipIcon.Info
            );
        }

        private static void OpenDownloadsFolder()
        {
            string defaultDir = Path.Combine(AppDir, "downloads");
            try
            {
                string settingsPath = Path.Combine(AppDir, "data", "settings.json");
                if (File.Exists(settingsPath))
                {
                    string json = File.ReadAllText(settingsPath);
                    var key = "\"downloadsDir\"";
                    int idx = json.IndexOf(key, StringComparison.OrdinalIgnoreCase);
                    if (idx >= 0)
                    {
                        int colon = json.IndexOf(':', idx);
                        int q1 = json.IndexOf('"', colon + 1);
                        int q2 = json.IndexOf('"', q1 + 1);
                        if (q1 > 0 && q2 > q1)
                        {
                            string parsed = json.Substring(q1 + 1, q2 - q1 - 1).Replace("\\\\", "\\");
                            if (Directory.Exists(parsed)) defaultDir = parsed;
                        }
                    }
                }
            }
            catch { }

            Directory.CreateDirectory(defaultDir);
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + defaultDir + "\"") { UseShellExecute = true });
        }

        private static void OpenAppWindow(string url)
        {
            // Try Edge or Chrome in chromeless --app mode for a true desktop app feel!
            string[] appBrowsers = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe")
            };

            foreach (string browser in appBrowsers)
            {
                if (File.Exists(browser))
                {
                    try
                    {
                        string profileDir = Path.Combine(AppDir, "data", "app-window");
                        Directory.CreateDirectory(profileDir);
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = browser,
                            Arguments = "--app=\"" + url + "\" --window-size=1180,820 --user-data-dir=\"" + profileDir + "\"",
                            UseShellExecute = false
                        });
                        return;
                    }
                    catch { }
                }
            }

            // Fallback to default browser
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }

        private static void ExitApp()
        {
            if (exiting) return;
            exiting = true;
            Cleanup();
            Application.Exit();
        }

        private static void Cleanup()
        {
            try
            {
                if (trayIcon != null)
                {
                    trayIcon.Visible = false;
                    trayIcon.Dispose();
                    trayIcon = null;
                }
            }
            catch { }

            try
            {
                if (nodeProcess != null && !nodeProcess.HasExited)
                {
                    nodeProcess.Kill();
                    nodeProcess.Dispose();
                    nodeProcess = null;
                }
            }
            catch { }
        }
    }
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

// Small key=value settings file in %AppData%\WiFiShare.
static class Settings
{
    public static readonly string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "WiFiShare");
    static readonly string FilePath = Path.Combine(Dir, "settings.txt");
    static Dictionary<string, string> map;

    static void Load()
    {
        if (map != null) return;
        map = new Dictionary<string, string>();
        try
        {
            foreach (string line in File.ReadAllLines(FilePath))
            {
                int k = line.IndexOf('=');
                if (k > 0) map[line.Substring(0, k)] = line.Substring(k + 1);
            }
        }
        catch { }
    }

    public static string Get(string key, string fallback)
    {
        Load();
        string v;
        return map.TryGetValue(key, out v) ? v : fallback;
    }

    public static void Set(string key, string value)
    {
        Load();
        map[key] = value;
        try
        {
            Directory.CreateDirectory(Dir);
            List<string> lines = new List<string>();
            foreach (KeyValuePair<string, string> e in map) lines.Add(e.Key + "=" + e.Value);
            File.WriteAllLines(FilePath, lines);
        }
        catch { }
    }
}

class MainForm : Form
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    static readonly string HistoryFile = Path.Combine(Settings.Dir, "history.txt");
    static readonly string ZipDir = Path.Combine(Path.GetTempPath(), "WiFiShare-zips");

    readonly Server server;
    readonly string ip;
    readonly PictureBox qr = new PictureBox();
    readonly TextBox link = new TextBox();
    readonly Label pin;
    readonly ListBox devices = new ListBox();
    readonly Label status;
    readonly CheckBox encrypt = new CheckBox();
    readonly NotifyIcon tray = new NotifyIcon();
    bool startHidden, exiting;

    string Url { get { return (server.Encrypt ? "https://" : "http://") + ip + ":" + server.Port; } }

    MainForm(Server server, string ip, bool startHidden)
    {
        this.server = server;
        this.ip = ip;
        this.startHidden = startHidden;

        Text = "WiFiShare";
        Icon = MakeIcon();
        ClientSize = new Size(320, 646);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.White;
        Font = new Font("Segoe UI", 10f);
        AllowDrop = true;

        Controls.Add(MakeLabel("Scan with your phone camera", 12, 11f, FontStyle.Bold));
        qr.SetBounds(30, 44, 260, 260);
        Controls.Add(qr);

        Controls.Add(MakeLabel("or open this address on a device on the same Wi-Fi:", 308, 8.5f, FontStyle.Regular));
        link.ReadOnly = true;
        link.BorderStyle = BorderStyle.None;
        link.BackColor = Color.White;
        link.TextAlign = HorizontalAlignment.Center;
        link.Font = new Font("Consolas", 12f, FontStyle.Bold);
        link.SetBounds(10, 332, 300, 26);
        Controls.Add(link);
        pin = MakeLabel("", 360, 13f, FontStyle.Bold);
        Controls.Add(pin);

        Controls.Add(MakeLabel("Connected devices (each one is private)", 390, 8.5f, FontStyle.Regular));
        devices.SetBounds(20, 416, 280, 64);
        devices.IntegralHeight = false;
        Controls.Add(devices);

        Controls.Add(MakeButton("Open folder", 20, 486, delegate
        {
            Room r = devices.SelectedItem as Room;
            Process.Start("explorer.exe", "\"" + (r != null ? r.Folder : server.Folder) + "\"");
        }));
        Controls.Add(MakeButton("Open in browser", 115, 486, delegate
        {
            Room r = Selected();
            if (r != null) Process.Start("http://127.0.0.1:" + server.Port + "/?room=" + r.Id);
        }));
        Controls.Add(MakeButton("Disconnect", 210, 486, delegate
        {
            Room r = Selected();
            if (r != null) server.Remove(r);
        }));
        Controls.Add(MakeButton("Send clipboard", 20, 524, delegate
        {
            Room r = Selected();
            if (r == null) return;
            string text = Clipboard.ContainsText() ? Clipboard.GetText().Trim() : "";
            if (text.Length == 0) { status.Text = "The clipboard has no text to send."; return; }
            server.AddNote(r, text);
            status.Text = "Clipboard text sent to " + r.Name;
        }));
        Controls.Add(MakeButton("History", 115, 524, delegate
        {
            if (!File.Exists(HistoryFile)) File.WriteAllText(HistoryFile, "");
            Process.Start("notepad.exe", "\"" + HistoryFile + "\"");
        }));
        Controls.Add(MakeButton("Save to…", 210, 524, delegate
        {
            using (FolderBrowserDialog d = new FolderBrowserDialog())
            {
                d.Description = "Folder where files received from new devices are saved";
                d.SelectedPath = server.Folder;
                if (d.ShowDialog(this) != DialogResult.OK) return;
                server.Folder = d.SelectedPath;
                Settings.Set("folder", d.SelectedPath);
                status.Text = "Devices that connect from now on save to " + d.SelectedPath;
            }
        }));

        encrypt.Text = "Encrypt (HTTPS)";
        encrypt.Font = new Font("Segoe UI", 8.5f);
        encrypt.SetBounds(22, 564, 135, 22);
        encrypt.Checked = server.Encrypt;
        encrypt.CheckedChanged += delegate { SetEncrypt(encrypt.Checked); };
        Controls.Add(encrypt);

        CheckBox auto = new CheckBox();
        auto.Text = "Start with Windows";
        auto.Font = new Font("Segoe UI", 8.5f);
        auto.SetBounds(165, 564, 140, 22);
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKey)) auto.Checked = k != null && k.GetValue("WiFiShare") != null;
        auto.CheckedChanged += delegate
        {
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (auto.Checked) k.SetValue("WiFiShare", "\"" + Application.ExecutablePath + "\" --tray");
                else k.DeleteValue("WiFiShare", false);
            }
        };
        Controls.Add(auto);

        status = MakeLabel("Drop files or folders here to send them to the selected device", 592, 9f, FontStyle.Regular);
        status.ForeColor = Color.DimGray;
        status.Height = 48;
        Controls.Add(status);

        DragEnter += delegate(object s, DragEventArgs e)
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop)) e.Effect = DragDropEffects.Copy;
        };
        DragDrop += delegate(object s, DragEventArgs e)
        {
            Room r = Selected();
            if (r != null) Share(r, (string[])e.Data.GetData(DataFormats.FileDrop));
        };

        ContextMenuStrip menu = new ContextMenuStrip();
        menu.Items.Add("Open WiFiShare", null, delegate { ShowWindow(); });
        menu.Items.Add("Open received folder", null, delegate { Process.Start("explorer.exe", "\"" + server.Folder + "\""); });
        menu.Items.Add("Exit", null, delegate { exiting = true; tray.Visible = false; Application.Exit(); });
        tray.Icon = Icon;
        tray.Text = "WiFiShare";
        tray.ContextMenuStrip = menu;
        tray.Visible = true;
        tray.DoubleClick += delegate { ShowWindow(); };

        server.Approve = delegate(string name, string addr)
        {
            return (bool)Invoke((Func<bool>)delegate
            {
                ShowWindow();
                TopMost = true;
                DialogResult d = MessageBox.Show(this, name + "  (" + addr + ")\nwants to connect.\n\nAllow it to share files with this PC?",
                    "WiFiShare", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                TopMost = false;
                return d == DialogResult.Yes;
            });
        };
        server.CodeChanged += delegate { Post(ShowCode); };
        server.RoomsChanged += delegate { Post(ShowDevices); };
        server.Received += delegate(Room r, string name)
        {
            Post(delegate
            {
                status.Text = "Received from " + r.Name + ": " + name;
                if (!Visible || !ContainsFocus) tray.ShowBalloonTip(4000, "WiFiShare", status.Text, ToolTipIcon.Info);
            });
        };
        server.Log += delegate(string line)
        {
            try
            {
                lock (HistoryFile) File.AppendAllText(HistoryFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm") + "  " + line + "\r\n");
            }
            catch { }
        };
        ShowCode();
    }

    // Started with Windows: stay in the tray until the user opens the window.
    protected override void SetVisibleCore(bool value)
    {
        if (startHidden)
        {
            startHidden = false;
            if (!IsHandleCreated) CreateHandle();
            value = false;
        }
        base.SetVisibleCore(value);
    }

    // Closing the window keeps WiFiShare running in the tray; Exit is in the tray menu.
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!exiting && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
            if (Settings.Get("trayTip", "") == "")
            {
                tray.ShowBalloonTip(5000, "WiFiShare is still running", "Right-click this icon and choose Exit to close it.", ToolTipIcon.Info);
                Settings.Set("trayTip", "1");
            }
        }
        base.OnFormClosing(e);
    }

    void ShowWindow()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }

    void SetEncrypt(bool on)
    {
        if (on && server.Cert == null)
        {
            try { server.Cert = Tls.LoadOrCreate(Settings.Dir, ip); }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Could not turn on encryption: " + ex.Message, "WiFiShare");
                encrypt.Checked = false;
                return;
            }
        }
        if (on && Settings.Get("httpsTip", "") == "")
        {
            MessageBox.Show(this, "Files are now encrypted between this PC and other devices.\n\n" +
                "The first time a phone connects, its browser shows a security warning because the PC makes its own certificate. " +
                "Choose Advanced, then Proceed (on iPhone: Show Details, then visit this website).",
                "WiFiShare", MessageBoxButtons.OK, MessageBoxIcon.Information);
            Settings.Set("httpsTip", "1");
        }
        server.Encrypt = on;
        Settings.Set("https", on ? "1" : "0");
        ShowCode();
    }

    void Share(Room r, string[] paths)
    {
        int files = 0;
        List<string> folders = new List<string>();
        foreach (string p in paths)
        {
            if (File.Exists(p)) { server.AddFile(r, p); files++; }
            else if (Directory.Exists(p)) folders.Add(p);
        }
        if (files > 0) status.Text = files + " file(s) now available to " + r.Name + " only";
        if (folders.Count == 0) return;

        // Folders go as one zip each; zipping can take a while, so it runs off the UI thread.
        status.Text = "Zipping " + folders.Count + " folder(s)…";
        ThreadPool.QueueUserWorkItem(delegate
        {
            string result = folders.Count + " folder(s) zipped and available to " + r.Name + " only";
            try
            {
                Directory.CreateDirectory(ZipDir);
                foreach (string folder in folders)
                {
                    string zip = Path.Combine(ZipDir, Path.GetFileName(folder.TrimEnd('\\')) + ".zip");
                    if (File.Exists(zip)) File.Delete(zip);
                    ZipFile.CreateFromDirectory(folder, zip, CompressionLevel.Fastest, true);
                    server.AddFile(r, zip);
                }
            }
            catch (Exception ex) { result = "Could not zip the folder: " + ex.Message; }
            Post(delegate { status.Text = result; });
        });
    }

    void Post(MethodInvoker action)
    {
        try { BeginInvoke(action); }
        catch { }
    }

    // The QR and code are single-use: a fresh one appears as soon as a device has used it.
    void ShowCode()
    {
        Image old = qr.Image;
        qr.Image = Qr.Render(Url + "/?pin=" + server.Code, 260);
        if (old != null) old.Dispose();
        link.Text = Url;
        pin.Text = "PIN  " + server.Code;
    }

    void ShowDevices()
    {
        Room keep = devices.SelectedItem as Room;
        devices.Items.Clear();
        foreach (Room r in server.Rooms()) devices.Items.Add(r);
        if (keep != null && devices.Items.Contains(keep)) devices.SelectedItem = keep;
        else if (devices.Items.Count > 0) devices.SelectedIndex = devices.Items.Count - 1;
    }

    Room Selected()
    {
        Room r = devices.SelectedItem as Room;
        if (r == null) status.Text = devices.Items.Count == 0 ? "No device connected yet. Scan the code with a phone first." : "Select a device in the list first.";
        return r;
    }

    Button MakeButton(string text, int x, int y, EventHandler click)
    {
        Button b = new Button();
        b.Text = text;
        b.Font = new Font("Segoe UI", 8.5f);
        b.SetBounds(x, y, 90, 32);
        b.Click += click;
        return b;
    }

    Label MakeLabel(string text, int y, float size, FontStyle style)
    {
        Label l = new Label();
        l.Text = text;
        l.Font = new Font("Segoe UI", size, style);
        l.TextAlign = ContentAlignment.MiddleCenter;
        l.SetBounds(10, y, 300, 26);
        return l;
    }

    static Icon MakeIcon()
    {
        using (Bitmap b = new Bitmap(32, 32))
        using (Graphics g = Graphics.FromImage(b))
        using (Pen p = new Pen(Color.White, 3f))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.FromArgb(37, 99, 235));
            g.DrawArc(p, 3, 8, 26, 26, 225, 90);
            g.DrawArc(p, 8, 13, 16, 16, 225, 90);
            g.FillEllipse(Brushes.White, 13, 18, 6, 6);
            return Icon.FromHandle(b.GetHicon());
        }
    }

    // The address other devices on the network can reach: the adapter used for the default route.
    static string LocalIp()
    {
        try
        {
            using (Socket s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp))
            {
                s.Connect("8.8.8.8", 65530); // UDP connect sends nothing; it only selects a route
                return ((IPEndPoint)s.LocalEndPoint).Address.ToString();
            }
        }
        catch { }
        foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (ni.OperationalStatus != OperationalStatus.Up || ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            foreach (UnicastIPAddressInformation a in ni.GetIPProperties().UnicastAddresses)
                if (a.Address.AddressFamily == AddressFamily.InterNetwork) return a.Address.ToString();
        }
        return null;
    }

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        bool first;
        using (Mutex one = new Mutex(true, "WiFiShare-single-instance", out first))
        {
            if (!first)
            {
                MessageBox.Show("WiFiShare is already running. Look for its icon near the clock.", "WiFiShare");
                return;
            }
            try
            {
                byte[] page;
                using (Stream rs = Assembly.GetExecutingAssembly().GetManifestResourceStream("index.html"))
                using (MemoryStream ms = new MemoryStream())
                {
                    rs.CopyTo(ms);
                    page = ms.ToArray();
                }
                try { if (Directory.Exists(ZipDir)) Directory.Delete(ZipDir, true); } catch { }

                string fallback = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "WiFiShare");
                string folder = Settings.Get("folder", fallback);
                Server server;
                try { server = new Server(folder, page); }
                catch { server = new Server(fallback, page); } // saved folder no longer reachable (e.g. unplugged drive)
                server.Start();
                string ip = LocalIp();
                if (ip == null)
                {
                    MessageBox.Show("No Wi-Fi or network connection found. Connect to Wi-Fi and start WiFiShare again.", "WiFiShare");
                    return;
                }
                if (Settings.Get("https", "0") == "1")
                {
                    try { server.Cert = Tls.LoadOrCreate(Settings.Dir, ip); server.Encrypt = true; }
                    catch { }
                }
                Application.Run(new MainForm(server, ip, Array.IndexOf(args, "--tray") >= 0));
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message, "WiFiShare");
            }
        }
    }
}

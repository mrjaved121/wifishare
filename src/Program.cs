using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Windows.Forms;

class MainForm : Form
{
    readonly Server server;
    readonly string url;
    readonly PictureBox qr = new PictureBox();
    readonly Label pin;
    readonly ListBox devices = new ListBox();
    readonly Label status;

    MainForm(Server server, string ip)
    {
        this.server = server;
        url = "http://" + ip + ":" + server.Port;

        Text = "WiFiShare";
        ClientSize = new Size(320, 610);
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
        TextBox link = new TextBox();
        link.Text = url;
        link.ReadOnly = true;
        link.BorderStyle = BorderStyle.None;
        link.BackColor = Color.White;
        link.TextAlign = HorizontalAlignment.Center;
        link.Font = new Font("Consolas", 13f, FontStyle.Bold);
        link.SetBounds(10, 332, 300, 26);
        Controls.Add(link);
        pin = MakeLabel("", 362, 13f, FontStyle.Bold);
        Controls.Add(pin);

        Controls.Add(MakeLabel("Connected devices (each one is private)", 396, 8.5f, FontStyle.Regular));
        devices.SetBounds(20, 422, 280, 76);
        devices.IntegralHeight = false;
        Controls.Add(devices);

        Controls.Add(MakeButton("Open folder", 20, delegate
        {
            Room r = devices.SelectedItem as Room;
            Process.Start("explorer.exe", "\"" + (r != null ? r.Folder : server.Folder) + "\"");
        }));
        Controls.Add(MakeButton("Open in browser", 115, delegate
        {
            Room r = Selected();
            if (r != null) Process.Start("http://127.0.0.1:" + server.Port + "/?room=" + r.Id);
        }));
        Controls.Add(MakeButton("Disconnect", 210, delegate
        {
            Room r = Selected();
            if (r != null) server.Remove(r);
        }));

        status = MakeLabel("Drop files on this window to send them to the selected device", 548, 9f, FontStyle.Regular);
        status.ForeColor = Color.DimGray;
        status.Height = 52;
        Controls.Add(status);

        DragEnter += delegate(object s, DragEventArgs e)
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop)) e.Effect = DragDropEffects.Copy;
        };
        DragDrop += delegate(object s, DragEventArgs e)
        {
            Room r = Selected();
            if (r == null) return;
            int n = 0;
            foreach (string p in (string[])e.Data.GetData(DataFormats.FileDrop))
                if (File.Exists(p)) { server.AddFile(r, p); n++; }
            status.Text = n > 0 ? n + " file(s) now available to " + r.Name + " only" : "Only files can be shared (not folders)";
        };

        server.Approve = delegate(string name, string addr)
        {
            return (bool)Invoke((Func<bool>)delegate
            {
                TopMost = true;
                Activate();
                DialogResult d = MessageBox.Show(this, name + "  (" + addr + ")\nwants to connect.\n\nAllow it to share files with this PC?",
                    "WiFiShare", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                TopMost = false;
                return d == DialogResult.Yes;
            });
        };
        server.CodeChanged += delegate { Post(ShowCode); };
        server.RoomsChanged += delegate { Post(ShowDevices); };
        server.Received += delegate(Room r, string name) { Post(delegate { status.Text = "Received from " + r.Name + ": " + name; }); };
        ShowCode();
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
        qr.Image = Qr.Render(url + "/?pin=" + server.Code, 260);
        if (old != null) old.Dispose();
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

    Button MakeButton(string text, int x, EventHandler click)
    {
        Button b = new Button();
        b.Text = text;
        b.Font = new Font("Segoe UI", 8.5f);
        b.SetBounds(x, 506, 90, 34);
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
    static void Main()
    {
        Application.EnableVisualStyles();
        try
        {
            byte[] page;
            using (Stream rs = Assembly.GetExecutingAssembly().GetManifestResourceStream("index.html"))
            using (MemoryStream ms = new MemoryStream())
            {
                rs.CopyTo(ms);
                page = ms.ToArray();
            }
            string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "WiFiShare");
            Server server = new Server(folder, page);
            server.Start();
            string ip = LocalIp();
            if (ip == null)
            {
                MessageBox.Show("No Wi-Fi or network connection found. Connect to Wi-Fi and start WiFiShare again.", "WiFiShare");
                return;
            }
            Application.Run(new MainForm(server, ip));
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "WiFiShare");
        }
    }
}

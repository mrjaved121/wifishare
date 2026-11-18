using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// One private space per paired device: its own folder, shared files and text.
// A device can only ever reach its own room; the PC picks which room it is looking at.
class Room
{
    public string Id, Token, Name, Ip, Folder;
    public readonly Dictionary<string, string> Extra = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public readonly List<string> Notes = new List<string>();
    public override string ToString() { return Name + "  (" + Ip + ")"; }
}

// Tiny HTTP server on a raw TcpListener (no admin rights / URL reservation needed).
class Server
{
    public int Port;
    public string Folder;                             // where new devices' folders are created
    public volatile bool Encrypt;                     // require HTTPS from other devices
    public volatile X509Certificate2 Cert;
    public string Code { get; private set; }          // one-time pairing code, replaced after every use
    public Func<string, string, bool> Approve;        // (device name, ip) -> allowed by the person at the PC
    public event Action CodeChanged;
    public event Action RoomsChanged;
    public event Action<Room, string> Received;
    public event Action<string> Log;                  // one line per completed transfer, for the history file

    readonly byte[] page;
    readonly object gate = new object();
    readonly List<Room> rooms = new List<Room>();
    readonly Dictionary<string, int> fails = new Dictionary<string, int>();
    TcpListener listener;

    public Server(string folder, byte[] page)
    {
        Folder = folder;
        this.page = page;
        Directory.CreateDirectory(folder);
        Code = NewCode();
    }

    public void Start()
    {
        for (int p = 8080; p < 8100 && listener == null; p++)
        {
            try
            {
                TcpListener l = new TcpListener(IPAddress.Any, p);
                l.Start();
                listener = l;
                Port = p;
            }
            catch (SocketException) { }
        }
        if (listener == null) throw new Exception("No free port between 8080 and 8099.");
        Thread t = new Thread(AcceptLoop);
        t.IsBackground = true;
        t.Start();
    }

    public Room[] Rooms()
    {
        lock (gate) return rooms.ToArray();
    }

    public void Remove(Room room)
    {
        lock (gate) rooms.Remove(room);
        Fire(RoomsChanged);
    }

    // Share a file from anywhere on disk with one device, without copying it.
    public void AddFile(Room room, string path)
    {
        if (!File.Exists(path)) return;
        lock (gate) room.Extra[Path.GetFileName(path)] = path;
    }

    public void AddNote(Room room, string text)
    {
        lock (gate)
        {
            room.Notes.Insert(0, text);
            if (room.Notes.Count > 30) room.Notes.RemoveAt(30);
        }
    }

    void Note(string line)
    {
        Action<string> log = Log;
        if (log != null) log(line);
    }

    static string Size(long n)
    {
        string[] u = { "B", "KB", "MB", "GB" };
        double v = n;
        int i = 0;
        while (v >= 1024 && i < 3) { v /= 1024; i++; }
        return (i == 0 ? v.ToString("0") : v.ToString("0.0")) + " " + u[i];
    }

    static void Fire(Action a)
    {
        if (a != null) a();
    }

    static byte[] RandomBytes(int n)
    {
        byte[] r = new byte[n];
        using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider()) rng.GetBytes(r);
        return r;
    }

    static string NewCode()
    {
        return (BitConverter.ToUInt32(RandomBytes(4), 0) % 1000000).ToString("D6");
    }

    static string RandomHex(int bytes)
    {
        return BitConverter.ToString(RandomBytes(bytes)).Replace("-", "").ToLowerInvariant();
    }

    void AcceptLoop()
    {
        while (true)
        {
            TcpClient c;
            try { c = listener.AcceptTcpClient(); }
            catch { return; }
            Thread t = new Thread(Handle);
            t.IsBackground = true;
            t.Start(c);
        }
    }

    void Handle(object state)
    {
        TcpClient c = (TcpClient)state;
        try
        {
            using (c)
            {
                c.NoDelay = true;
                c.ReceiveTimeout = 30000;
                c.SendTimeout = 30000;
                Stream ns = c.GetStream();
                // HTTP and HTTPS share the port: a TLS connection always starts with byte 0x16.
                byte[] peek = new byte[1];
                bool tls = c.Client.Receive(peek, 0, 1, SocketFlags.Peek) == 1 && peek[0] == 0x16;
                if (tls)
                {
                    X509Certificate2 cert = Cert;
                    if (cert == null) return;
                    SslStream ssl = new SslStream(ns, false);
                    ssl.AuthenticateAsServer(cert, false, (SslProtocols)3072 /* TLS 1.2 */, false);
                    ns = ssl;
                }
                Stream input = new BufferedStream(ns, 65536);
                string head = ReadHead(input);
                if (head == null) return;

                string[] lines = head.Split(new[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
                string[] first = lines[0].Split(' ');
                if (first.Length < 2) return;
                string method = first[0], target = first[1];
                Dictionary<string, string> h = new Dictionary<string, string>();
                for (int i = 1; i < lines.Length; i++)
                {
                    int k = lines[i].IndexOf(':');
                    if (k > 0) h[lines[i].Substring(0, k).Trim().ToLowerInvariant()] = lines[i].Substring(k + 1).Trim();
                }
                int qi = target.IndexOf('?');
                string path = qi < 0 ? target : target.Substring(0, qi);
                Dictionary<string, string> q = ParseQuery(qi < 0 ? "" : target.Substring(qi + 1));

                IPAddress remote = ((IPEndPoint)c.Client.RemoteEndPoint).Address;
                bool local = IPAddress.IsLoopback(remote);
                if (Encrypt && !tls && !local)
                {
                    // Other devices must use HTTPS when encryption is on. (The PC's own browser stays on loopback.)
                    string host;
                    if (h.TryGetValue("host", out host) && Regex.IsMatch(host, @"^[\w.\-:\[\]]+$"))
                        Send(ns, "301 Moved Permanently", "text/plain", new byte[0], "Location: https://" + host + target + "\r\n");
                    return;
                }
                Room room;
                if (local)
                {
                    // The PC itself: it views one room at a time, chosen from the app window.
                    string id;
                    if (q.TryGetValue("room", out id) && FindRoom(id, false) != null)
                    {
                        Send(ns, "302 Found", "text/plain", new byte[0], "Location: /\r\nSet-Cookie: room=" + id + "; Path=/; HttpOnly; SameSite=Strict\r\n");
                        return;
                    }
                    room = FindRoom(Cookie(h, "room"), false);
                    if (room == null)
                    {
                        Send(ns, "401 Unauthorized", "text/html; charset=utf-8", Encoding.UTF8.GetBytes(
                            Shell("<p>Select a connected device in the WiFiShare window, then click <b>Open in browser</b>.</p>")), null);
                        return;
                    }
                }
                else
                {
                    room = FindRoom(Cookie(h, "ws"), true);
                    if (room == null)
                    {
                        string ua;
                        h.TryGetValue("user-agent", out ua);
                        Pair(ns, remote.ToString(), q, ua ?? "", tls);
                        return;
                    }
                }
                Route(ns, input, room, local, method, path, q, h);
            }
        }
        catch { }
    }

    Room FindRoom(string key, bool byToken)
    {
        if (string.IsNullOrEmpty(key)) return null;
        lock (gate)
            foreach (Room r in rooms)
                if ((byToken ? r.Token : r.Id) == key) return r;
        return null;
    }

    static string Cookie(Dictionary<string, string> h, string name)
    {
        string cookie;
        if (!h.TryGetValue("cookie", out cookie)) return null;
        foreach (string part in cookie.Split(';'))
        {
            string p = part.Trim();
            if (p.StartsWith(name + "=")) return p.Substring(name.Length + 1);
        }
        return null;
    }

    static string Shell(string body)
    {
        return "<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
            "<title>WiFiShare</title><body style='font-family:system-ui,sans-serif;max-width:320px;margin:15vh auto;padding:0 16px;text-align:center'>" +
            "<h2>WiFiShare</h2>" + body + "</body>";
    }

    // New device: needs the current one-time code, then a Yes from the person at the PC.
    void Pair(Stream ns, string ip, Dictionary<string, string> q, string userAgent, bool tls)
    {
        int n;
        lock (gate) fails.TryGetValue(ip, out n);
        if (n >= 10)
        {
            Send(ns, "429 Too Many Requests", "text/html; charset=utf-8", Encoding.UTF8.GetBytes(Shell("<p>Too many wrong codes. Restart WiFiShare on the PC.</p>")), null);
            return;
        }
        string pin;
        if (q.TryGetValue("pin", out pin))
        {
            bool ok;
            lock (gate)
            {
                ok = pin == Code;
                if (ok) Code = NewCode(); // used up, even if the PC then says no
                else fails[ip] = n + 1;
            }
            if (ok)
            {
                Fire(CodeChanged);
                string name = DeviceName(userAgent);
                Func<string, string, bool> approve = Approve;
                if (approve != null && !approve(name, ip))
                {
                    Send(ns, "403 Forbidden", "text/html; charset=utf-8", Encoding.UTF8.GetBytes(Shell("<p>The PC declined this connection.</p>")), null);
                    return;
                }
                Room room = new Room();
                room.Id = RandomHex(8);
                room.Token = RandomHex(16);
                room.Name = name;
                room.Ip = ip;
                lock (gate)
                {
                    string dir = Path.Combine(Folder, name);
                    for (int i = 2; rooms.Exists(r => string.Equals(r.Folder, dir, StringComparison.OrdinalIgnoreCase)); i++)
                        dir = Path.Combine(Folder, name + " " + i);
                    room.Folder = dir;
                    Directory.CreateDirectory(dir);
                    rooms.Add(room);
                }
                Fire(RoomsChanged);
                Send(ns, "302 Found", "text/plain", new byte[0],
                    "Location: /\r\nSet-Cookie: ws=" + room.Token + "; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict" + (tls ? "; Secure" : "") + "\r\n");
                return;
            }
            Thread.Sleep(500);
        }
        string form = "<p>Enter the code shown on the PC</p><form method='get' action='/'>" +
            "<input name='pin' inputmode='numeric' maxlength='6' autofocus style='font-size:28px;width:100%;text-align:center;box-sizing:border-box;padding:8px'>" +
            "<button style='font-size:18px;margin-top:12px;padding:10px;width:100%'>Connect</button></form>";
        Send(ns, "401 Unauthorized", "text/html; charset=utf-8", Encoding.UTF8.GetBytes(Shell(form)), null);
    }

    static string DeviceName(string ua)
    {
        string dev = ua.Contains("iPhone") ? "iPhone" : ua.Contains("iPad") ? "iPad" : ua.Contains("Android") ? "Android"
            : ua.Contains("Windows") ? "Windows PC" : ua.Contains("Macintosh") ? "Mac" : ua.Contains("Linux") ? "Linux PC" : "Device";
        string br = ua.Contains("Edg") ? "Edge" : ua.Contains("Firefox") || ua.Contains("FxiOS") ? "Firefox"
            : ua.Contains("Chrome") || ua.Contains("CriOS") ? "Chrome" : ua.Contains("Safari") ? "Safari" : "";
        return br.Length > 0 ? dev + " " + br : dev;
    }

    void Route(Stream ns, Stream input, Room room, bool local, string method, string path, Dictionary<string, string> q, Dictionary<string, string> h)
    {
        string name;
        q.TryGetValue("n", out name);
        long len = 0;
        string cl;
        bool hasLen = h.TryGetValue("content-length", out cl) && long.TryParse(cl, out len) && len >= 0;

        if (method == "GET" && path == "/")
            Send(ns, "200 OK", "text/html; charset=utf-8", page, "Cache-Control: no-cache\r\n");
        else if (method == "GET" && path == "/api/state")
            Send(ns, "200 OK", "application/json", Encoding.UTF8.GetBytes(StateJson(room, local)), "Cache-Control: no-store\r\n");
        else if (method == "GET" && path == "/dl" && name != null)
            Download(ns, room, name, local);
        else if (method == "PUT" && path == "/up" && name != null && hasLen)
            Upload(ns, input, room, name, len, local);
        else if (method == "POST" && path == "/api/note" && hasLen && len <= 65536)
        {
            byte[] buf = new byte[len];
            ReadExact(input, buf, (int)len);
            string text = Encoding.UTF8.GetString(buf).Trim();
            if (text.Length > 0) AddNote(room, text);
            Send(ns, "200 OK", "text/plain", new byte[0], null);
        }
        else
            Send(ns, "404 Not Found", "text/plain", Encoding.UTF8.GetBytes("Not found"), null);
    }

    void Upload(Stream ns, Stream input, Room room, string rawName, long len, bool local)
    {
        string tmp = Path.Combine(room.Folder, Guid.NewGuid().ToString("N") + ".part");
        string dest;
        try
        {
            using (FileStream fs = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536))
            {
                byte[] buf = new byte[65536];
                long left = len;
                while (left > 0)
                {
                    int r = input.Read(buf, 0, (int)Math.Min(buf.Length, left));
                    if (r <= 0) throw new IOException("Upload interrupted");
                    fs.Write(buf, 0, r);
                    left -= r;
                }
            }
            lock (gate)
            {
                dest = Unique(room.Folder, Clean(rawName));
                File.Move(tmp, dest);
            }
        }
        catch
        {
            try { File.Delete(tmp); } catch { }
            throw;
        }
        Send(ns, "200 OK", "text/plain", new byte[0], null);
        if (local) return;
        Note("Received from " + room.Name + ": " + Path.GetFileName(dest) + " (" + Size(len) + ")");
        Action<Room, string> ev = Received;
        if (ev != null) ev(room, Path.GetFileName(dest));
    }

    void Download(Stream ns, Room room, string rawName, bool local)
    {
        string file = Path.Combine(room.Folder, Clean(rawName));
        if (!File.Exists(file))
        {
            string p;
            lock (gate) file = room.Extra.TryGetValue(rawName, out p) ? p : null;
        }
        if (file == null || !File.Exists(file))
        {
            Send(ns, "404 Not Found", "text/plain", Encoding.UTF8.GetBytes("File not found"), null);
            return;
        }
        using (FileStream fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 65536))
        {
            string head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: " + fs.Length +
                "\r\nContent-Disposition: attachment; filename*=UTF-8''" + Uri.EscapeDataString(Path.GetFileName(file)) +
                "\r\nConnection: close\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(head);
            ns.Write(hb, 0, hb.Length);
            fs.CopyTo(ns, 65536);
            if (!local) Note("Sent to " + room.Name + ": " + Path.GetFileName(file) + " (" + Size(fs.Length) + ")");
        }
    }

    string StateJson(Room room, bool local)
    {
        List<FileInfo> files = new List<FileInfo>();
        HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string f in Directory.GetFiles(room.Folder))
        {
            if (f.EndsWith(".part", StringComparison.OrdinalIgnoreCase)) continue;
            FileInfo fi = new FileInfo(f);
            if ((fi.Attributes & FileAttributes.Hidden) != 0) continue;
            files.Add(fi);
            seen.Add(fi.Name);
        }
        StringBuilder sb = new StringBuilder("{\"peer\":").Append(Json(local ? room.Name : "this PC")).Append(",\"files\":[");
        lock (gate)
        {
            foreach (KeyValuePair<string, string> e in room.Extra)
                if (!seen.Contains(e.Key) && File.Exists(e.Value)) files.Add(new FileInfo(e.Value));
            files.Sort((a, b) => b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc));
            for (int i = 0; i < files.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("{\"n\":").Append(Json(files[i].Name)).Append(",\"s\":").Append(files[i].Length).Append('}');
            }
            sb.Append("],\"notes\":[");
            for (int i = 0; i < room.Notes.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append(Json(room.Notes[i]));
            }
        }
        return sb.Append("]}").ToString();
    }

    static string Json(string s)
    {
        StringBuilder sb = new StringBuilder("\"");
        foreach (char ch in s)
        {
            if (ch == '"' || ch == '\\') sb.Append('\\').Append(ch);
            else if (ch < 32 || ch == 0x2028 || ch == 0x2029) sb.Append("\\u").Append(((int)ch).ToString("x4"));
            else sb.Append(ch);
        }
        return sb.Append('"').ToString();
    }

    // Strip any path and characters Windows does not allow, so uploads can only land in the room folder.
    static string Clean(string name)
    {
        int cut = Math.Max(name.LastIndexOf('/'), name.LastIndexOf('\\'));
        if (cut >= 0) name = name.Substring(cut + 1);
        StringBuilder sb = new StringBuilder();
        char[] bad = Path.GetInvalidFileNameChars();
        foreach (char ch in name) sb.Append(Array.IndexOf(bad, ch) >= 0 ? '_' : ch);
        name = sb.ToString().Trim().TrimEnd('.', ' ');
        if (name.Length > 150) name = name.Substring(0, 100) + Path.GetExtension(name);
        if (name.Length == 0) name = "file";
        if (Regex.IsMatch(name, @"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase)) name = "_" + name;
        if (name.EndsWith(".part", StringComparison.OrdinalIgnoreCase)) name += "_";
        return name;
    }

    static string Unique(string folder, string name)
    {
        string dest = Path.Combine(folder, name);
        string stem = Path.GetFileNameWithoutExtension(name), ext = Path.GetExtension(name);
        for (int i = 1; File.Exists(dest); i++) dest = Path.Combine(folder, stem + " (" + i + ")" + ext);
        return dest;
    }

    static Dictionary<string, string> ParseQuery(string query)
    {
        Dictionary<string, string> q = new Dictionary<string, string>();
        foreach (string pair in query.Split('&'))
        {
            int k = pair.IndexOf('=');
            if (k <= 0) continue;
            try { q[pair.Substring(0, k)] = Uri.UnescapeDataString(pair.Substring(k + 1).Replace('+', ' ')); }
            catch { }
        }
        return q;
    }

    static string ReadHead(Stream s)
    {
        MemoryStream ms = new MemoryStream();
        int state = 0;
        while (ms.Length < 16384)
        {
            int b = s.ReadByte();
            if (b < 0) return null;
            ms.WriteByte((byte)b);
            if (b == (state % 2 == 0 ? '\r' : '\n')) state++; else state = b == '\r' ? 1 : 0;
            if (state == 4) return Encoding.UTF8.GetString(ms.ToArray());
        }
        return null;
    }

    static void ReadExact(Stream s, byte[] buf, int len)
    {
        int got = 0;
        while (got < len)
        {
            int r = s.Read(buf, got, len - got);
            if (r <= 0) throw new IOException("Request interrupted");
            got += r;
        }
    }

    static void Send(Stream ns, string status, string type, byte[] body, string extraHeaders)
    {
        string head = "HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.Length +
            "\r\n" + (extraHeaders ?? "") + "Connection: close\r\n\r\n";
        byte[] hb = Encoding.ASCII.GetBytes(head);
        ns.Write(hb, 0, hb.Length);
        ns.Write(body, 0, body.Length);
    }
}

// Interview prompter overlay: always-on-top dark card, excluded from capture,
// with global hotkeys and a typewriter reveal. MIT; layout ideas from dsh-meeting (MIT).
using System;
using System.Drawing;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace InterviewPrompterOverlay
{
    internal static class Native
    {
        [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
        [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
        [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint affinity);
        [DllImport("user32.dll")] public static extern bool ReleaseCapture();
        [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    }

    internal class WheelFilter : IMessageFilter
    {
        private readonly OverlayForm form;
        public WheelFilter(OverlayForm f) { form = f; }
        public bool PreFilterMessage(ref Message m)
        {
            if (m.Msg == 0x020A)
            {
                if ((Control.ModifierKeys & Keys.Control) == Keys.Control && form.Visible)
                {
                    Point pt = form.PointToClient(Cursor.Position);
                    if (form.ClientRectangle.Contains(pt))
                    {
                        int delta = (short)((m.WParam.ToInt64() >> 16) & 0xFFFF);
                        if (delta != 0) { form.AdjustFont(delta > 0 ? 1 : -1); return true; }
                    }
                }
            }
            return false;
        }
    }

    internal class OverlayForm : Form
    {
        private const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
        private const uint MOD_ALT = 0x0001, MOD_CONTROL = 0x0002, MOD_SHIFT = 0x0004, MOD_WIN = 0x0008;
        private const uint VK_Q = 0x51, VK_W = 0x57, VK_E = 0x45, VK_R = 0x52, VK_S = 0x53, VK_Z = 0x5A, VK_X = 0x58;

        private readonly Label title = new Label();
        private readonly Label body = new Label();
        private readonly TextBox input = new TextBox();
        private readonly Panel head = new Panel();
        private readonly Label grip = new Label();
        private readonly Label hints = new Label();
        private readonly Label corner = new Label();
        private readonly Label prevBtn = new Label();
        private readonly Label nextBtn = new Label();
        private readonly Panel frame = new Panel();

        private string fullText = "";
        private int shown = 0;
        private readonly System.Windows.Forms.Timer typer = new System.Windows.Forms.Timer { Interval = 28 };
        private int charsPerTick = 2;
        private int fontSize = 13;
        private readonly System.Windows.Forms.Timer boundsTimer = new System.Windows.Forms.Timer { Interval = 600 };

        private TcpListener listener;
        private TcpClient hostClient;
        private NetworkStream hostStream;
        private Thread acceptThread;

        public OverlayForm()
        {
            this.FormBorderStyle = FormBorderStyle.None;
            this.TopMost = true;
            this.ShowInTaskbar = false;
            this.StartPosition = FormStartPosition.Manual;
            var wa = Screen.PrimaryScreen.WorkingArea;
            this.MinimumSize = new Size(360, 150);
            this.Size = new Size(620, 300);
            this.Location = new Point(wa.Right - 640, wa.Top + 20);
            this.BackColor = Color.FromArgb(18, 18, 20);
            this.Opacity = 0.86;

            head.Height = 28;
            head.BackColor = Color.FromArgb(28, 28, 32);
            this.Controls.Add(head);

            title.Text = "面试提词器";
            title.ForeColor = Color.FromArgb(150, 150, 160);
            title.Font = new Font("Microsoft YaHei UI", 9f);
            title.TextAlign = ContentAlignment.MiddleLeft;
            title.AutoEllipsis = true;
            head.Controls.Add(title);
            hints.Text = "Q 显隐 W 换答案 Z/X 翻题 E 手动 R 听 S 藏（均 Alt+）";
            hints.Font = new Font("Microsoft YaHei UI", 8.25f);
            hints.ForeColor = Color.FromArgb(120, 120, 132);
            hints.TextAlign = ContentAlignment.MiddleRight;
            head.Controls.Add(hints);
            grip.Text = "\u283f";
            grip.Font = new Font("Segoe UI Symbol", 10f);
            grip.ForeColor = Color.FromArgb(160, 160, 170);
            grip.TextAlign = ContentAlignment.MiddleCenter;
            grip.Cursor = Cursors.SizeAll;
            head.Controls.Add(grip);
            head.Resize += (s, e) => LayoutHead();
            LayoutHead();
            AttachMoveResize(head);
            AttachMoveResize(title);
            AttachMoveResize(hints);
            AttachMoveResize(grip);

            body.AutoSize = false;
            body.ForeColor = Color.FromArgb(240, 240, 245);
            body.Font = new Font("Microsoft YaHei UI", 13f);
            body.BackColor = Color.Transparent;
            body.Padding = new Padding(24, 10, 24, 10);
            body.Text = "";
            body.TextAlign = ContentAlignment.TopLeft;
            body.Paint += (s, e) => { using (var pen = new Pen(Color.FromArgb(70, 110, 160), 1)) e.Graphics.DrawRectangle(pen, 0, 0, body.Width - 1, body.Height - 1); };
            AttachMoveResize(body);
            this.Controls.Add(body);

            input.Height = 30;
            input.Visible = false;
            input.BackColor = Color.FromArgb(40, 40, 46);
            input.ForeColor = Color.White;
            input.BorderStyle = BorderStyle.FixedSingle;
            input.Font = new Font("Microsoft YaHei UI", 11f);
            input.KeyDown += (s, e) => {
                if (e.KeyCode == Keys.Enter) {
                    string t = input.Text.Trim();
                    input.Text = ""; input.Visible = false;
                    if (t.Length > 0) SendToHost("MANUAL " + Convert.ToBase64String(Encoding.UTF8.GetBytes(t)));
                    e.SuppressKeyPress = true;
                } else if (e.KeyCode == Keys.Escape) {
                    input.Text = ""; input.Visible = false;
                }
            };
            corner.Text = "\u25e2";
            corner.Font = new Font("Segoe UI Symbol", 9f);
            corner.ForeColor = Color.FromArgb(130, 130, 145);
            corner.TextAlign = ContentAlignment.BottomRight;
            corner.BackColor = Color.Transparent;
            corner.Size = new Size(18, 18);
            corner.Cursor = Cursors.SizeNWSE;
            corner.MouseDown += (c, e) => { if (e.Button == MouseButtons.Left) { Native.ReleaseCapture(); Native.SendMessage(this.Handle, 0xA1, (IntPtr)17, IntPtr.Zero); } };
            prevBtn.Text = "\u2039";
            prevBtn.Font = new Font("Segoe UI Symbol", 16f);
            prevBtn.ForeColor = Color.FromArgb(170, 170, 180);
            prevBtn.BackColor = Color.FromArgb(24, 24, 28);
            prevBtn.TextAlign = ContentAlignment.MiddleCenter;
            prevBtn.Cursor = Cursors.Hand;
            prevBtn.Click += (s, e) => SendToHost("HOTKEY qprev");
            this.Controls.Add(prevBtn);
            nextBtn.Text = "\u203a";
            nextBtn.Font = new Font("Segoe UI Symbol", 16f);
            nextBtn.ForeColor = Color.FromArgb(170, 170, 180);
            nextBtn.BackColor = Color.FromArgb(24, 24, 28);
            nextBtn.TextAlign = ContentAlignment.MiddleCenter;
            nextBtn.Cursor = Cursors.Hand;
            nextBtn.Click += (s, e) => SendToHost("HOTKEY qnext");
            this.Controls.Add(nextBtn);
            this.Controls.Add(corner);
            corner.BringToFront();
            corner.Location = new Point(this.ClientSize.Width - corner.Width, this.ClientSize.Height - corner.Height);
            this.Controls.Add(input);
            prevBtn.BringToFront();
            nextBtn.BringToFront();
            this.Resize += (s, e) => LayoutAll();
            input.VisibleChanged += (s, e) => LayoutAll();
            LayoutAll();

            boundsTimer.Tick += (s, e) => { boundsTimer.Stop(); SendToHost("BOUNDS " + this.Left + " " + this.Top + " " + this.Width + " " + this.Height); };
            this.Move += (s, e) => { boundsTimer.Stop(); boundsTimer.Start(); };
            this.Resize += (s, e) => { boundsTimer.Stop(); boundsTimer.Start(); };
            typer.Tick += (s, e) => {
                if (shown >= fullText.Length) { typer.Stop(); return; }
                shown += Math.Min(charsPerTick, fullText.Length - shown);
                body.Text = fullText.Substring(0, shown);
            };

            Application.AddMessageFilter(new WheelFilter(this));
            WriteLog("overlay: starting");
            StartServer();
            StartHotkeys();
        }

        public void AdjustFont(int d)
        {
            fontSize = Math.Max(8, Math.Min(48, fontSize + d));
            body.Font = new Font("Microsoft YaHei UI", fontSize);
            SendToHost("FONTSIZE " + fontSize);
        }

        private void WriteLog(string s) { try { Console.Error.WriteLine(s); Console.Error.Flush(); } catch {} }

        private void ShowDrag(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                Native.ReleaseCapture();
                Native.SendMessage(this.Handle, 0xA1, (IntPtr)0x2, IntPtr.Zero);
            }
        }

        private void LayoutAll()
        {
            int w = this.ClientSize.Width, h = this.ClientSize.Height;
            head.Bounds = new Rectangle(0, 0, w, 28);
            int inputH = input.Visible ? input.Height : 0;
            body.Bounds = new Rectangle(0, 28, w, Math.Max(0, h - 28 - inputH));
            input.Bounds = new Rectangle(0, h - inputH, w, input.Height);
            corner.Location = new Point(w - corner.Width, h - corner.Height);
            int by = 28 + Math.Max(0, (h - 28) / 2 - 24);
            prevBtn.Bounds = new Rectangle(0, by, 20, 48);
            nextBtn.Bounds = new Rectangle(w - 20, by, 20, 48);
        }

        private void LayoutHead()
        {
            int w = head.Width, h = head.Height;
            int hintW = Math.Min(380, Math.Max(0, w - 130));
            grip.SetBounds(0, 0, 22, h);
            title.SetBounds(22, 0, Math.Max(0, w - 22 - hintW), h);
            hints.SetBounds(w - hintW, 0, hintW, h);
        }

        private bool dragging = false;
        private Point dragOffset;

        private void AttachMoveResize(Control c)
        {
            c.MouseDown += (s, e) => {
                if (e.Button != MouseButtons.Left) return;
                Point pt = this.PointToClient(c.PointToScreen(e.Location));
                bool right = this.ClientSize.Width - pt.X <= 10;
                bool bottom = this.ClientSize.Height - pt.Y <= 10;
                if (right && bottom) { Native.ReleaseCapture(); Native.SendMessage(this.Handle, 0xA1, (IntPtr)17, IntPtr.Zero); return; }
                if (right) { Native.ReleaseCapture(); Native.SendMessage(this.Handle, 0xA1, (IntPtr)11, IntPtr.Zero); return; }
                if (bottom) { Native.ReleaseCapture(); Native.SendMessage(this.Handle, 0xA1, (IntPtr)15, IntPtr.Zero); return; }
                dragging = true;
                dragOffset = new Point(Cursor.Position.X - this.Left, Cursor.Position.Y - this.Top);
                c.Capture = true;
            };
            c.MouseMove += (s, e) => {
                if (dragging) {
                    this.Location = new Point(Cursor.Position.X - dragOffset.X, Cursor.Position.Y - dragOffset.Y);
                    return;
                }
                Point pt = this.PointToClient(c.PointToScreen(e.Location));
                bool right = this.ClientSize.Width - pt.X <= 10;
                bool bottom = this.ClientSize.Height - pt.Y <= 10;
                c.Cursor = right && bottom ? Cursors.SizeNWSE : right ? Cursors.SizeWE : bottom ? Cursors.SizeNS : Cursors.Default;
            };
            c.MouseUp += (s, e) => {
                if (e.Button == MouseButtons.Left) { dragging = false; c.Capture = false; }
            };
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            bool ok = Native.SetWindowDisplayAffinity(this.Handle, WDA_EXCLUDEFROMCAPTURE);
            WriteLog("overlay: WDA_EXCLUDEFROMCAPTURE=" + ok);
        }

        private readonly System.Collections.Generic.Dictionary<int, string> hotkeySpecs = new System.Collections.Generic.Dictionary<int, string> {
            { 1, "Alt+Q" }, { 2, "Alt+W" }, { 3, "Alt+E" }, { 4, "Alt+R" }, { 5, "Alt+S" }, { 6, "Alt+Z" }, { 7, "Alt+X" } };

        private static bool ParseHotkey(string s, out uint mods, out uint vk)
        {
            mods = 0; vk = 0;
            if (string.IsNullOrWhiteSpace(s) || s.Trim().ToLower() == "none") return false;
            string[] parts = s.Split('+');
            string key = parts[parts.Length - 1].Trim();
            for (int i = 0; i < parts.Length - 1; i++)
            {
                switch (parts[i].Trim().ToLower())
                {
                    case "alt": mods |= 0x0001; break;
                    case "ctrl": case "control": mods |= 0x0002; break;
                    case "shift": mods |= 0x0004; break;
                    case "win": case "windows": mods |= 0x0008; break;
                }
            }
            if (key.Length == 1)
            {
                char c = char.ToUpper(key[0]);
                if (c >= 'A' && c <= 'Z') { vk = (uint)c; return true; }
                if (c >= '0' && c <= '9') { vk = (uint)Keys.D0 + (uint)(c - '0'); return true; }
            }
            Keys k;
            if (Enum.TryParse<Keys>(key, true, out k)) { vk = (uint)k; return true; }
            return false;
        }

        private void ApplyHotkeys()
        {
            for (int i = 1; i <= 7; i++) Native.UnregisterHotKey(this.Handle, i);
            foreach (var kv in hotkeySpecs)
            {
                uint mods, vk;
                if (ParseHotkey(kv.Value, out mods, out vk))
                {
                    bool ok = Native.RegisterHotKey(this.Handle, kv.Key, mods, vk);
                    WriteLog("overlay: hotkey " + kv.Key + " = " + kv.Value + " -> " + ok);
                }
            }
            hints.Text = "显隐 " + hotkeySpecs[1] + " · 换答案 " + hotkeySpecs[2] + " · 翻页 " + hotkeySpecs[6] + "/" + hotkeySpecs[7] + " · 手动 " + hotkeySpecs[3] + " · 听 " + hotkeySpecs[4];
        }

        private void StartHotkeys() { ApplyHotkeys(); }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0312)
            {
                int id = m.WParam.ToInt32();
                if (id == 1) { this.Visible = !this.Visible; }
                else if (id == 2) SendToHost("HOTKEY next");
                else if (id == 3) { input.Visible = true; input.Focus(); }
                else if (id == 4) SendToHost("HOTKEY listen");
                else if (id == 5) this.Visible = false;
                else if (id == 6) SendToHost("HOTKEY qprev");
                else if (id == 7) SendToHost("HOTKEY qnext");
            }
            base.WndProc(ref m);
        }

        private void StartServer()
        {
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            int port = ((IPEndPoint)listener.LocalEndpoint).Port;
            WriteLog("overlay: listening " + port);
            acceptThread = new Thread(() => {
                try {
                    while (true) {
                        var c = listener.AcceptTcpClient();
                        hostClient = c;
                        hostStream = c.GetStream();
                        var th = new Thread(() => ReadHost(c));
                        th.IsBackground = true; th.Start();
                    }
                } catch { }
            });
            acceptThread.IsBackground = true;
            acceptThread.Start();
        }

        private void ReadHost(TcpClient c)
        {
            try {
                var st = c.GetStream();
                var buf = new byte[65536];
                var sb = new StringBuilder();
                int n;
                while ((n = st.Read(buf, 0, buf.Length)) > 0) {
                    sb.Append(Encoding.UTF8.GetString(buf, 0, n));
                    string s = sb.ToString();
                    int idx;
                    while ((idx = s.IndexOf('\n')) >= 0) {
                        string line = s.Substring(0, idx).TrimEnd('\r');
                        s = s.Substring(idx + 1);
                        HandleHostLine(line);
                    }
                    sb.Length = 0; sb.Append(s);
                }
            } catch { }
        }

        private void HandleHostLine(string line)
        {
            if (line.StartsWith("SHOW ")) {
                try {
                    string t = Encoding.UTF8.GetString(Convert.FromBase64String(line.Substring(5)));
                    this.BeginInvoke((Action)(() => {
                        if (t.Length > fullText.Length && t.StartsWith(fullText) && fullText.Length > 0) {
                            fullText = t;
                            if (!typer.Enabled && shown < fullText.Length) typer.Start();
                        } else {
                            fullText = t; shown = 0; body.Text = ""; typer.Stop(); typer.Start();
                        }
                        if (!this.Visible) this.Visible = true;
                    }));
                } catch {}
            } else if (line == "HIDE") { this.BeginInvoke((Action)(() => this.Visible = false)); }
            else if (line.StartsWith("KEY "))
            {
                string[] a = line.Substring(4).Trim().Split(' ');
                int id; if (a.Length >= 2 && int.TryParse(a[0], out id))
                {
                    string combo = a[1] == "none" ? "" : string.Join("+", a, 1, a.Length - 1);
                    hotkeySpecs[id] = combo;
                    this.BeginInvoke((Action)(() => ApplyHotkeys()));
                }
            }
            else if (line.StartsWith("BOUNDS "))
            {
                string[] bb = line.Substring(7).Trim().Split(' ');
                int bx, by2, bw, bh;
                if (bb.Length >= 4 && int.TryParse(bb[0], out bx) && int.TryParse(bb[1], out by2) && int.TryParse(bb[2], out bw) && int.TryParse(bb[3], out bh))
                {
                    if (bw < 360) bw = 360; if (bh < 150) bh = 150;
                    this.BeginInvoke((Action)(() => { this.Bounds = new Rectangle(bx, by2, bw, bh); }));
                }
            }
            else if (line.StartsWith("PAGE ")) { string pg = line.Substring(5).Trim(); this.BeginInvoke((Action)(() => { title.Text = "面试提词器  " + pg; })); }
            else if (line == "CLEAR") { this.BeginInvoke((Action)(() => { fullText = ""; shown = 0; body.Text = ""; typer.Stop(); })); }
            else if (line.StartsWith("SPEED ")) { int.TryParse(line.Substring(6), out charsPerTick); if (charsPerTick < 1) charsPerTick = 1; }
            else if (line.StartsWith("SIZE ")) { int sz; if (int.TryParse(line.Substring(5).Trim(), out sz)) { if (sz < 8) sz = 8; if (sz > 48) sz = 48; fontSize = sz; this.BeginInvoke((Action)(() => { body.Font = new Font("Microsoft YaHei UI", sz); })); } }
            else if (line.StartsWith("COLOR ")) { string hex = line.Substring(6).Trim(); try { Color c = ColorTranslator.FromHtml(hex); this.BeginInvoke((Action)(() => { body.ForeColor = c; })); } catch {} }
        }

        private void SendToHost(string s)
        {
            try {
                if (hostStream == null) return;
                var b = Encoding.UTF8.GetBytes(s + "\n");
                hostStream.Write(b, 0, b.Length);
                hostStream.Flush();
            } catch { }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            for (int i = 1; i <= 7; i++) Native.UnregisterHotKey(this.Handle, i);
            try { listener.Stop(); } catch {}
            base.OnFormClosing(e);
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new OverlayForm());
        }
    }
}

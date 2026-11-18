using System;
using System.Drawing;

// Minimal QR encoder: byte mode, error correction L, versions 1-5 (up to 106 bytes), mask 0.
// Enough for a LAN URL, and keeps the app dependency-free.
static class Qr
{
    static readonly int[] Capacity = { 17, 32, 53, 78, 106 };
    static readonly int[] DataWords = { 19, 34, 55, 80, 108 };
    static readonly int[] EccWords = { 7, 10, 15, 20, 26 };

    public static bool[,] Encode(byte[] data)
    {
        int version = 0;
        for (int i = 0; i < Capacity.Length; i++)
            if (data.Length <= Capacity[i]) { version = i + 1; break; }
        if (version == 0) throw new ArgumentException("Text too long for QR code");

        int nd = DataWords[version - 1], ne = EccWords[version - 1];
        byte[] cw = new byte[nd + ne];
        int pos = 0;
        Action<int, int> put = (val, bits) =>
        {
            for (int i = bits - 1; i >= 0; i--, pos++)
                if (((val >> i) & 1) != 0) cw[pos >> 3] |= (byte)(0x80 >> (pos & 7));
        };
        put(4, 4);
        put(data.Length, 8);
        foreach (byte b in data) put(b, 8);
        put(0, Math.Min(4, nd * 8 - pos));
        pos = (pos + 7) & ~7;
        for (int i = pos / 8, k = 0; i < nd; i++, k++) cw[i] = (byte)(k % 2 == 0 ? 0xEC : 0x11);

        // Reed-Solomon error correction (single block for these versions at level L)
        byte[] gen = new byte[ne];
        gen[ne - 1] = 1;
        int root = 1;
        for (int i = 0; i < ne; i++)
        {
            for (int j = 0; j < ne; j++)
            {
                gen[j] = Mul(gen[j], root);
                if (j + 1 < ne) gen[j] ^= gen[j + 1];
            }
            root = Mul(root, 2);
        }
        byte[] rem = new byte[ne];
        for (int i = 0; i < nd; i++)
        {
            int factor = cw[i] ^ rem[0];
            Array.Copy(rem, 1, rem, 0, ne - 1);
            rem[ne - 1] = 0;
            for (int j = 0; j < ne; j++) rem[j] ^= Mul(gen[j], factor);
        }
        Array.Copy(rem, 0, cw, nd, ne);

        int size = 17 + 4 * version;
        bool[,] m = new bool[size, size];   // [y, x]
        bool[,] fn = new bool[size, size];
        Action<int, int, bool> set = (x, y, dark) => { m[y, x] = dark; fn[y, x] = true; };

        for (int i = 0; i < size; i++) { set(6, i, i % 2 == 0); set(i, 6, i % 2 == 0); }

        int[][] finders = { new[] { 3, 3 }, new[] { size - 4, 3 }, new[] { 3, size - 4 } };
        foreach (int[] f in finders)
            for (int dy = -4; dy <= 4; dy++)
                for (int dx = -4; dx <= 4; dx++)
                {
                    int x = f[0] + dx, y = f[1] + dy;
                    if (x < 0 || y < 0 || x >= size || y >= size) continue;
                    int d = Math.Max(Math.Abs(dx), Math.Abs(dy));
                    set(x, y, d != 2 && d != 4);
                }

        if (version >= 2)
            for (int dy = -2; dy <= 2; dy++)
                for (int dx = -2; dx <= 2; dx++)
                    set(size - 7 + dx, size - 7 + dy, Math.Max(Math.Abs(dx), Math.Abs(dy)) != 1);

        // Format info: level L (01), mask 0
        int fdata = 1 << 3, frem = fdata;
        for (int i = 0; i < 10; i++) frem = (frem << 1) ^ ((frem >> 9) * 0x537);
        int fbits = ((fdata << 10) | frem) ^ 0x5412;
        Func<int, bool> fb = i => ((fbits >> i) & 1) != 0;
        for (int i = 0; i <= 5; i++) set(8, i, fb(i));
        set(8, 7, fb(6)); set(8, 8, fb(7)); set(7, 8, fb(8));
        for (int i = 9; i < 15; i++) set(14 - i, 8, fb(i));
        for (int i = 0; i < 8; i++) set(size - 1 - i, 8, fb(i));
        for (int i = 8; i < 15; i++) set(8, size - 15 + i, fb(i));
        set(8, size - 8, true);

        // Zigzag data placement, then mask 0
        int bit = 0, total = cw.Length * 8;
        for (int right = size - 1; right >= 1; right -= 2)
        {
            if (right == 6) right = 5;
            for (int vert = 0; vert < size; vert++)
                for (int j = 0; j < 2; j++)
                {
                    int x = right - j;
                    bool upward = ((right + 1) & 2) == 0;
                    int y = upward ? size - 1 - vert : vert;
                    if (fn[y, x]) continue;
                    if (bit < total)
                    {
                        m[y, x] = ((cw[bit >> 3] >> (7 - (bit & 7))) & 1) != 0;
                        bit++;
                    }
                    if ((x + y) % 2 == 0) m[y, x] = !m[y, x];
                }
        }
        return m;
    }

    static byte Mul(int x, int y)
    {
        int z = 0;
        for (int i = 7; i >= 0; i--)
        {
            z = (z << 1) ^ ((z >> 7) * 0x11D);
            z ^= ((y >> i) & 1) * x;
        }
        return (byte)z;
    }

    public static Bitmap Render(string text, int pixels)
    {
        bool[,] m = Encode(System.Text.Encoding.UTF8.GetBytes(text));
        int n = m.GetLength(0);
        int scale = Math.Max(1, pixels / (n + 8));
        int off = (pixels - n * scale) / 2;
        Bitmap bmp = new Bitmap(pixels, pixels);
        using (Graphics g = Graphics.FromImage(bmp))
        {
            g.Clear(Color.White);
            for (int y = 0; y < n; y++)
                for (int x = 0; x < n; x++)
                    if (m[y, x]) g.FillRectangle(Brushes.Black, off + x * scale, off + y * scale, scale, scale);
        }
        return bmp;
    }
}

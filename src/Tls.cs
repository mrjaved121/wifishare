using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

// Self-signed certificate for the optional HTTPS mode. It is kept (encrypted for this Windows user)
// so a phone that has accepted it once is not asked again every time the app starts.
static class Tls
{
    public static X509Certificate2 LoadOrCreate(string dir, string ip)
    {
        Directory.CreateDirectory(dir);
        string path = Path.Combine(dir, "cert-" + ip.Replace(':', '_') + ".bin");
        if (File.Exists(path))
        {
            try
            {
                byte[] saved = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser);
                X509Certificate2 old = new X509Certificate2(saved, "");
                if (old.NotAfter > DateTime.Now.AddDays(7)) return old;
            }
            catch { }
        }

        byte[] pfx;
        using (RSA rsa = RSA.Create(2048))
        {
            CertificateRequest req = new CertificateRequest("CN=WiFiShare", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            SubjectAlternativeNameBuilder san = new SubjectAlternativeNameBuilder();
            san.AddIpAddress(IPAddress.Parse(ip));
            san.AddDnsName("localhost");
            req.CertificateExtensions.Add(san.Build());
            OidCollection usage = new OidCollection();
            usage.Add(new Oid("1.3.6.1.5.5.7.3.1")); // server authentication
            req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(usage, false));
            // iPhones reject server certificates valid for more than 825 days.
            using (X509Certificate2 made = req.CreateSelfSigned(DateTimeOffset.Now.AddDays(-1), DateTimeOffset.Now.AddDays(800)))
                pfx = made.Export(X509ContentType.Pfx, "");
        }
        File.WriteAllBytes(path, ProtectedData.Protect(pfx, null, DataProtectionScope.CurrentUser));
        return new X509Certificate2(pfx, "");
    }
}

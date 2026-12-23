import io
import os
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from BE import app_packages


def signed_zip() -> bytes:
    plain = io.BytesIO()
    with zipfile.ZipFile(plain, "w") as pack:
        pack.writestr("AndroidManifest.xml", "app")
    data = plain.getvalue()
    end = data.rfind(b"PK\x05\x06")
    start = struct.unpack_from("<I", data, end + 16)[0]
    pair = struct.pack("<QI", 4 + 9, 0x7109871A) + b"signature"
    size = struct.pack("<Q", len(pair) + 24)
    block = size + pair + size + app_packages.APK_MAGIC
    tail = bytearray(data[start:])
    struct.pack_into("<I", tail, end - start + 16, start + len(block))
    return data[:start] + block + bytes(tail)


class AppPackagesTest(unittest.TestCase):
    def test_apk_keeps_signature_and_files(self):
        apk = signed_zip()
        once = app_packages.note_in_apk(apk, b"https://one.example")
        twice = app_packages.note_in_apk(once, b"https://two.example")
        self.assertIn(b"signature", twice)
        self.assertIn(b"https://two.example", twice)
        self.assertNotIn(b"https://one.example", twice)
        with zipfile.ZipFile(io.BytesIO(twice)) as pack:
            self.assertEqual(pack.read("AndroidManifest.xml"), b"app")

    def test_unsigned_apk_is_refused(self):
        plain = io.BytesIO()
        with zipfile.ZipFile(plain, "w") as pack:
            pack.writestr("a", "b")
        with self.assertRaises(app_packages.PackageError):
            app_packages.note_in_apk(plain.getvalue(), b"x")

    def test_setup_names_the_host_and_the_part(self):
        with tempfile.TemporaryDirectory() as folder:
            app = Path(folder) / "windows"
            app.mkdir()
            (app / "ZoneTradingSetup.exe").write_bytes(b"setup")
            with mock.patch.dict(os.environ, {app_packages.TEMPLATES_ENV: folder}):
                self.assertEqual(
                    app_packages.available(),
                    {"windows": True, "connector": True, "android": False},
                )
                content = app_packages.make("windows", "https://host.example/x")
                small = app_packages.make("connector", "https://host.example/x")
                with self.assertRaises(app_packages.PackageError):
                    app_packages.make("android", "https://host.example")
        self.assertTrue(content.startswith(b"setup") and len(content) == 5 + 512 + 12)
        self.assertIn(b"https://host.example\napp\n", content)
        self.assertIn(b"https://host.example\nconnector\n", small)
        again = app_packages.note_in_setup(content, "https://b.example", "app")
        self.assertEqual(len(again), len(content))


if __name__ == "__main__":
    unittest.main()

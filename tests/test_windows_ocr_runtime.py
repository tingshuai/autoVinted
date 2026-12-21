import io
import unittest

from PIL import Image, ImageDraw, ImageFont

from vinted_automation.offline_ocr import BINARY, recognize_install


class WindowsOcrRuntimeTests(unittest.TestCase):
    def test_tesseract_reads_synthetic_app_store_install_button(self):
        self.assertTrue(BINARY.is_file(), f"Tesseract is missing at {BINARY}")
        image = Image.new("RGB", (600, 1000), "white")
        draw = ImageDraw.Draw(image)
        font = ImageFont.load_default(size=48)
        draw.text((35, 90), "Vinted", fill="black", font=font)
        draw.text((35, 170), "App Store", fill="black", font=font)
        draw.text((430, 875), "Install", fill="black", font=font)
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        result = recognize_install(buffer.getvalue())
        self.assertEqual(result.get("state"), "install", result)
        self.assertEqual(result.get("engine"), "tesseract")


if __name__ == "__main__":
    unittest.main()

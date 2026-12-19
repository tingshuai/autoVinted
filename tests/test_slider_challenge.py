import unittest

from PIL import Image, ImageDraw

from vinted_automation.actions.slider_challenge import locate_slider


def _card_with_handles():
    image = Image.new("RGB", (828, 900), (255, 255, 255))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((80, 200, 750, 760), radius=24, fill=(244, 245, 244))
    draw.rounded_rectangle((130, 640, 280, 740), radius=16, outline=(20, 20, 20), width=6,
                           fill=(255, 255, 255))
    draw.rounded_rectangle((560, 640, 710, 740), radius=16, outline=(170, 174, 172), width=6,
                           fill=(255, 255, 255))
    return image, draw


class SliderChallengeTests(unittest.TestCase):
    def test_blank_slider_releases_on_the_right_target(self):
        image, _draw = _card_with_handles()
        geometry = locate_slider(image, screen_width=414, screen_height=450)
        self.assertIsNotNone(geometry)
        self.assertIsNone(geometry.gap_ratio)
        self.assertAlmostEqual(geometry.release[0], geometry.target[0], delta=1)
        self.assertAlmostEqual(geometry.release[1], geometry.handle[1], delta=1)

    def test_colored_gap_sets_the_drag_ratio(self):
        image, draw = _card_with_handles()
        draw.rectangle((140, 240, 210, 300), fill=(40, 120, 220))
        draw.rectangle((120, 320, 710, 540), fill=(70, 130, 90))
        for x in range(120, 710, 18):
            draw.rectangle((x, 320, x + 8, 540), fill=(40 + (x % 50), 110, 70))
        draw.rectangle((470, 360, 560, 500), fill=(18, 36, 28))
        geometry = locate_slider(image, screen_width=414, screen_height=450)
        self.assertIsNotNone(geometry)
        self.assertGreater(geometry.gap_ratio, 0.5)
        self.assertLess(geometry.gap_ratio, 0.7)
        self.assertLess(geometry.release[0], geometry.target[0] - 20)


if __name__ == "__main__":
    unittest.main()

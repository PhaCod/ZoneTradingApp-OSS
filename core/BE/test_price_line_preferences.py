import unittest

from BE.price_line_preferences import PriceLineStyle


class PriceLineDefaultsTests(unittest.TestCase):
    def test_missing_countdown_position_defaults_to_left(self):
        style = PriceLineStyle.model_validate({})
        self.assertEqual(style.currentPriceCountdownPosition, "left")

    def test_explicit_saved_countdown_positions_roundtrip_unchanged(self):
        for position in ("left", "right", "top", "bottom"):
            with self.subTest(position=position):
                style = PriceLineStyle.model_validate(
                    {"currentPriceCountdownPosition": position}
                )
                restored = PriceLineStyle.model_validate(style.model_dump())
                self.assertEqual(restored.currentPriceCountdownPosition, position)


if __name__ == "__main__":
    unittest.main()

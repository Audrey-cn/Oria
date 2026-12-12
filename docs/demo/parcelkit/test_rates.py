import unittest

from rates import shipping


class ShippingRates(unittest.TestCase):
    def test_empty_cart_has_base_rate(self):
        self.assertEqual(shipping(0), 5)

    def test_below_threshold(self):
        self.assertEqual(shipping(49.99), 5)

    def test_free_shipping_at_50(self):
        self.assertEqual(shipping(50), 0)

    def test_above_threshold(self):
        self.assertEqual(shipping(50.01), 0)

    def test_express(self):
        self.assertEqual(shipping(10, speed="express"), 12)

    def test_international(self):
        self.assertEqual(shipping(70, "international"), 15)

    def test_express_international(self):
        self.assertEqual(shipping(30, "international", "express"), 24)

    def test_negative_cart(self):
        with self.assertRaises(ValueError):
            shipping(-1)

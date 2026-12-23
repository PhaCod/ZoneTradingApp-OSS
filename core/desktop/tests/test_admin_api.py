import unittest

from zonetrading_server.admin_api import routed_address

TABLE = """
          0.0.0.0          0.0.0.0         On-link        172.16.0.2      5
          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.59     35
          0.0.0.0          0.0.0.0         10.0.0.1         10.0.0.9     50
"""


class LanAddressTests(unittest.TestCase):
    def test_a_vpn_is_not_the_local_network(self):
        self.assertEqual(routed_address(TABLE), "192.168.1.59")
        self.assertEqual(routed_address(""), "")


if __name__ == "__main__":
    unittest.main()

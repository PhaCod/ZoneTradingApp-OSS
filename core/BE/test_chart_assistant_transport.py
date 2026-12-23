"""Deterministic networking tests: no external hosts, user credentials or sockets."""

import socket
import ssl
import unittest
from unittest.mock import Mock, patch
from urllib.request import Request

from BE.chart_assistant_transport import (
    provider_ssl_context,
    connect_provider,
    ProviderHTTPSConnection,
    ProviderHTTPSHandler,
)

V4 = (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.0.2.1", 443))
V6 = (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2001:db8::1", 443, 0, 0))


class ProviderTransportTests(unittest.TestCase):
    def test_ipv4_precedes_broken_ipv6_without_patching_global_dns(self):
        connection = Mock()
        with patch(
            "BE.chart_assistant_transport.socket.getaddrinfo", return_value=[V6, V4]
        ), patch(
            "BE.chart_assistant_transport.socket.socket", return_value=connection
        ) as factory:
            result = connect_provider(
                ("generativelanguage.googleapis.com", 443), timeout=20
            )
        self.assertIs(result, connection)
        factory.assert_called_once_with(socket.AF_INET, socket.SOCK_STREAM, 6)
        connection.connect.assert_called_once_with(V4[4])
        self.assertEqual(connection.settimeout.call_args_list[-1].args, (20,))
        self.assertLessEqual(connection.settimeout.call_args_list[0].args[0], 3)
        connection.close.assert_not_called()

    def test_ipv6_remains_available_when_ipv4_fails_and_failed_socket_is_closed(self):
        broken, good = Mock(), Mock()
        broken.connect.side_effect = ConnectionRefusedError()
        with patch(
            "BE.chart_assistant_transport.socket.getaddrinfo", return_value=[V6, V4, V4]
        ), patch(
            "BE.chart_assistant_transport.socket.socket", side_effect=[broken, good]
        ) as factory:
            result = connect_provider(
                ("provider.example", 443), timeout=20, source_address=("127.0.0.1", 0)
            )
        self.assertIs(result, good)
        self.assertEqual(factory.call_count, 2)
        broken.close.assert_called_once()
        good.bind.assert_called_once_with(("127.0.0.1", 0))
        good.connect.assert_called_once_with(V6[4])

    def test_connection_deadline_and_repeated_addresses_do_not_multiply_wait(self):
        broken = Mock()
        broken.connect.side_effect = TimeoutError()
        with patch(
            "BE.chart_assistant_transport.socket.getaddrinfo", return_value=[V4, V4, V6]
        ), patch(
            "BE.chart_assistant_transport.socket.socket", return_value=broken
        ) as factory, patch(
            "BE.chart_assistant_transport.monotonic", side_effect=[0, 0, 11]
        ):
            with self.assertRaises(TimeoutError):
                connect_provider(("provider.example", 443), timeout=20)
        self.assertEqual(factory.call_count, 1)
        broken.close.assert_called_once()

    def test_working_ipv6_is_tried_before_exhausting_every_ipv4_address(self):
        broken, good = Mock(), Mock()
        broken.connect.side_effect = TimeoutError()
        other_v4 = (*V4[:4], ("192.0.2.2", 443))
        with patch(
            "BE.chart_assistant_transport.socket.getaddrinfo",
            return_value=[V6, V4, other_v4],
        ), patch(
            "BE.chart_assistant_transport.socket.socket", side_effect=[broken, good]
        ) as factory:
            self.assertIs(connect_provider(("provider.example", 443), timeout=20), good)
        self.assertEqual(factory.call_args_list[1].args[0], socket.AF_INET6)

    def test_tls_keeps_original_host_and_certificate_verification(self):
        context = ssl.create_default_context()
        handler = ProviderHTTPSHandler(context=context)
        request = Request("https://generativelanguage.googleapis.com/v1beta/models")
        with patch.object(handler, "do_open", return_value="ok") as open_request:
            self.assertEqual(handler.https_open(request), "ok")
        self.assertIs(open_request.call_args.args[0], ProviderHTTPSConnection)
        self.assertIs(open_request.call_args.kwargs["context"], context)
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        connection = ProviderHTTPSConnection(
            "generativelanguage.googleapis.com", context=context
        )
        self.assertEqual(connection.host, "generativelanguage.googleapis.com")
        self.assertIs(connection._create_connection, connect_provider)

    def test_provider_roots_add_certifi_and_keep_verification(self):
        import certifi

        bundle = ssl.create_default_context(cafile=certifi.where())
        context = provider_ssl_context()
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        # Every Mozilla root is trusted, e.g. GlobalSign R46 used by DNSE/VNDirect.
        self.assertGreaterEqual(
            context.cert_store_stats()["x509_ca"], bundle.cert_store_stats()["x509_ca"]
        )

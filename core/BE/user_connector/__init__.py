"""Users trade and read data through their own MT5 instead of the host's.

The user runs the ``connector`` program next to their MT5. It calls out to this server
and stays connected; :mod:`hub` passes the owner's requests to it. The host never holds
MT5 logins and nobody but the paired account reaches the connection.
"""

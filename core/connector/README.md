# ZoneTrading Connector

Links the MT5 accounts on a user's own Windows PC to their account on a ZoneTrading host.

The program users see is the admin app's own window and Core, started in member mode
(`ZONETRADING_MEMBER=1`, see `desktop/zonetrading_server/member.py`): it manages any number of
MT5 accounts, each for prices, trading or both, and gives each its own connection.

- `agent.py` keeps one connection and answers what comes through it.
- `config.py` says which addresses and codes are accepted. Plain HTTP only on this PC or its
  own network.
- `BE/user_connector/rules.py` lists the only requests that may pass; both sides check it.
- An order is never sent again by itself: without an answer the app is told that the result
  is unknown.
- Behind a proxy set `ZONETRADING_PUBLIC_URL` on the host to the address users open, and let
  the proxy pass the WebSocket `/ws/connector`.

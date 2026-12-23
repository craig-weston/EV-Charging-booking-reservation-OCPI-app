"""Find a charging bay for a truck and book it. Python 3.9+, nothing to install.

    npm run sandbox                          (in one terminal)
    python3 examples/python/book_a_bay.py    (in another)

For a real fleet, set DEPOTCHARGE_URL (https://your-deployment/api), DEPOTCHARGE_KEY and TRUCK.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

API = os.environ.get("DEPOTCHARGE_URL", "http://localhost:8787/api")
KEY = os.environ.get("DEPOTCHARGE_KEY", "fck_sandbox-only-key-never-use-for-real-0000000")
TRUCK = os.environ.get("TRUCK", "PN74 EVH")


def call(method, path, body=None):
    req = urllib.request.Request(
        API + path, method=method, data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json", "User-Agent": "my-fms/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            return json.load(res)["data"]
    except urllib.error.HTTPError as e:
        sys.exit(f"{e.code}: {json.load(e)['error']['message']}")


# 1. Which fleet is this key for?
fleet = call("GET", "/key")["fleet"]
print("Connected to", fleet["name"])

# 2. Bays this truck fits, near Daventry, tomorrow at 13:00 UTC, for 45 minutes.
at = (datetime.now(timezone.utc) + timedelta(days=1)).replace(hour=13, minute=0, second=0, microsecond=0)
query = urllib.parse.urlencode({"plate": TRUCK, "at": at.strftime("%Y-%m-%dT%H:%M:%SZ"), "minutes": 45, "lat": 52.35, "lon": -1.17, "radius_km": 150})
options = call("GET", f"/fleets/{fleet['id']}/slots?{query}")["options"]
if not options:
    sys.exit("No bays found. Try a wider radius or another time")
for o in options[:3]:
    print(f"  {o['site']['name']}, {o['site']['distance_km']} km, {o['start_at']}, {o['power_kw']} kW")

# 3. Book the first one: "book" is the whole request.
booking = call("POST", f"/fleets/{fleet['id']}/bookings", options[0]["book"])

# 4. The operator answers within seconds. (With a webhook you'd be told instead of asking.)
for _ in range(20):
    if booking["reservation_status"] != "PENDING":
        break
    time.sleep(0.5)
    booking = call("GET", f"/fleets/{fleet['id']}/bookings/{booking['id']}")
print(f"Booking {booking['authorization_reference']}: {booking['reservation_status']}")
sys.exit(0 if booking["reservation_status"] == "RESERVED" else 1)

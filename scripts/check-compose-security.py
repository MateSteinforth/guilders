#!/usr/bin/env python3
"""Validate rendered security properties of the local PostgreSQL Compose service."""

import json
import sys


def fail(message: str) -> None:
    raise SystemExit(f"compose security check failed: {message}")


try:
    rendered = json.load(sys.stdin)
    postgres = rendered["services"]["postgres"]
except (KeyError, TypeError, json.JSONDecodeError) as error:
    fail(f"invalid rendered Compose JSON ({error})")

ports = postgres.get("ports")
if not isinstance(ports, list) or len(ports) != 1:
    fail("postgres must publish exactly one port")

port = ports[0]
if port.get("host_ip") != "127.0.0.1":
    fail("default host binding must be 127.0.0.1")
if str(port.get("published")) != "5432" or int(port.get("target", 0)) != 5432:
    fail("default published and target ports must be 5432")

environment = postgres.get("environment", {})
password = environment.get("POSTGRES_PASSWORD")
if not isinstance(password, str) or not password or password == "postgres":
    fail("POSTGRES_PASSWORD must be a supplied non-default value")
if environment.get("POSTGRES_USER") != "postgres" or environment.get("POSTGRES_DB") != "guilders":
    fail("database identity changed unexpectedly")

healthcheck = " ".join(postgres.get("healthcheck", {}).get("test", []))
if password in healthcheck or "POSTGRES_PASSWORD" in healthcheck:
    fail("healthcheck must not contain the database password")

print("compose security check: loopback-only, required secret, password-free healthcheck")

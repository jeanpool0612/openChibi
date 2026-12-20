import assert from "node:assert/strict";
import { test } from "node:test";

import { parseTailscaleStatusJson } from "../../src/local-ai-setup/local-ai-setup-contract.js";

test("parseTailscaleStatusJson extracts 100.x.x.x self IP and sorts online peers first", () => {
  const sample = JSON.stringify({
    BackendState: "Running",
    Self: {
      HostName: "portatil-chibi",
      TailscaleIPs: ["fd7a:115c:a1e0::1", "100.88.12.5"],
    },
    Peer: {
      nodeOffline: {
        HostName: "nas-backup",
        DNSName: "nas-backup.tailnet.ts.net.",
        TailscaleIPs: ["100.88.12.99"],
        Online: false,
      },
      nodeOnline: {
        HostName: "servidor-strata",
        DNSName: "servidor-strata.tailnet.ts.net.",
        TailscaleIPs: ["fd7a:115c:a1e0::2", "100.88.12.30"],
        Online: true,
      },
    },
  });

  const parsed = parseTailscaleStatusJson(sample);
  assert.equal(parsed.installed, true);
  assert.equal(parsed.connected, true);
  assert.equal(parsed.selfIp, "100.88.12.5");
  assert.equal(parsed.selfHostName, "portatil-chibi");
  assert.equal(parsed.peers.length, 2);
  assert.equal(parsed.peers[0]?.hostName, "servidor-strata");
  assert.equal(parsed.peers[0]?.ip, "100.88.12.30");
  assert.equal(parsed.peers[0]?.online, true);
  assert.equal(parsed.peers[0]?.dnsName, "servidor-strata.tailnet.ts.net");
  assert.equal(parsed.peers[1]?.hostName, "nas-backup");
  assert.equal(parsed.peers[1]?.online, false);
});

test("parseTailscaleStatusJson reports disconnected when BackendState is Stopped", () => {
  const parsed = parseTailscaleStatusJson(JSON.stringify({ BackendState: "Stopped" }));
  assert.equal(parsed.installed, true);
  assert.equal(parsed.connected, false);
  assert.equal(parsed.peers.length, 0);
});

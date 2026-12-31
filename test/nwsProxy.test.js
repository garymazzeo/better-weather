"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");

const lib = path.join(__dirname, "..", "api", "nws_lib.php");
const skip = spawnSync("php", ["-v"]).error ? "needs PHP" : false;

const ok = (res) => res.end('{"ok":true}');
const fail = (status) => (res) => {
  res.writeHead(status, { "X-Correlation-Id": "abc123" });
  res.end("{}");
};
const drop = (res) => res.destroy();
const hang = () => {};

/**
 * Request a path from a stand-in for NWS, through the proxy's own function.
 * @param {function[]} replies - one for each request expected. More get the last one.
 */
async function request(t, replies, { url = "/gridpoints/OKX/33,44", seconds = 30 } = {}) {
  let count = 0;
  const nws = http.createServer((req, res) => {
    replies[Math.min(count++, replies.length - 1)](res);
  });
  await new Promise((resolve) => nws.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    nws.closeAllConnections();
    nws.close();
  });

  const code =
    "require $argv[1]; echo json_encode(better_weather_nws_request($argv[2], (int) $argv[3]));";
  const address = `http://127.0.0.1:${nws.address().port}${url}`;
  /* An empty error_log sends the log to stderr */
  const options = ["-d", "error_log=", "-d", "log_errors=1", "-d", "display_errors=0"];
  const php = spawn("php", [...options, "-r", code, "--", lib, address, String(seconds)]);
  let output = "";
  let log = "";
  php.stdout.on("data", (data) => (output += data));
  php.stderr.on("data", (data) => (log += data));
  await new Promise((resolve) => php.on("close", resolve));
  return { result: JSON.parse(output), log: log.trim(), count };
}

test("the NWS proxy", { skip, concurrency: true }, async (t) => {
  const tests = {
    "doesn't repeat or log a request that works": async (t) => {
      const { result, log, count } = await request(t, [ok]);
      assert.equal(result.status, 200);
      assert.equal(count, 1);
      assert.equal(log, "");
    },

    "tries again after a 5xx, and logs the failure": async (t) => {
      for (const status of [500, 502, 503, 504]) {
        const { result, log, count } = await request(t, [fail(status), ok]);
        assert.equal(result.ok, true);
        assert.equal(result.body, '{"ok":true}');
        assert.equal(count, 2);
        assert.match(log, new RegExp(`status=${status} curl=0 .*attempt=1 id=abc123`));
        assert.match(log, /\/gridpoints\/OKX\/33,44$/);
        assert.equal(log.split("\n").length, 1);
      }
    },

    "tries again after a dropped connection": async (t) => {
      const { result, log, count } = await request(t, [drop, ok]);
      assert.equal(result.ok, true);
      assert.equal(count, 2);
      assert.match(log, /status=0 curl=[1-9]/);
    },

    "gives up after the second failure": async (t) => {
      const { result, log, count } = await request(t, [fail(503)]);
      assert.equal(result.ok, false);
      assert.equal(result.status, 503);
      assert.equal(count, 2);
      assert.match(log, /attempt=1[^]*attempt=2/);
    },

    "doesn't try again after a timeout": async (t) => {
      const { result, log, count } = await request(t, [hang], { seconds: 2 });
      assert.equal(result.status, 502);
      assert.equal(count, 1);
      assert.match(log, /curl=28/);
    },

    "keeps both tries within the time limit": async (t) => {
      const started = Date.now();
      const { result, count } = await request(t, [fail(502), hang], { seconds: 3 });
      assert.equal(result.ok, false);
      assert.equal(count, 2);
      /* A second try with the full 3 seconds would take over 4 */
      assert.ok(Date.now() - started < 3900);
    },

    "doesn't try again after a rate limit or a 404": async (t) => {
      const limited = await request(t, [fail(429)]);
      assert.equal(limited.result.status, 429);
      assert.equal(limited.count, 1);
      assert.match(limited.log, /status=429/);

      /* Normal for a location outside the US, so not logged */
      const missing = await request(t, [fail(404)]);
      assert.equal(missing.result.status, 404);
      assert.equal(missing.count, 1);
      assert.equal(missing.log, "");
    },

    "leaves the visitor's coordinates out of the log": async (t) => {
      const { log } = await request(t, [fail(500)], { url: "/points/40.7484,-73.9967" });
      assert.match(log, /\/points\/\[hidden\]$/m);
      assert.doesNotMatch(log, /40\.7|73\.9/);
    },
  };
  await Promise.all(Object.entries(tests).map(([name, run]) => t.test(name, run)));
});

// SPDX-License-Identifier: GPL-3.0-only
// In-process controller regression. Only the AP's effects are modeled.
// No transport socket, wall-clock changes, or production state directory.
#include "controller.hpp"
#include "churn.hpp"

namespace {
const string id = "02:00:00:00:00:01";
const string first = slot(1, 1), stale = slot(1, 2), added = slot(1, 3),
             foreign = slot(1, 4);
using Inventory = map<string, string>;
using Steps = vector<string>;

J network(const string &key, const string &ssid) {
  return {{"type", "wlan"}, {"profile", "default"}, {"slot", key},
          {"ssid", ssid}, {"key", "example-only"}};
}
Config config(J one, J two) {
  return Config(J::array({J{{"type", "controller"}, {"interface", "lo"}}, one, two}));
}

// Use a real Session with both halves of DTLS connected by memory BIOs.
// After handshake, inspect the production queue before encryption. The
// invalid fd discards the datagrams. Native tests cover UDP transport.
Session &connectAP(Controller &ac) {
  static auto server = serverContext("", true);
  static Context client(SSL_CTX_new(DTLS_client_method()), SSL_CTX_free);
  require(bool(client), "client context");
  auto &a = ac.aps.at(id);
  a.session = make_unique<Session>(server.get(), -1, sockaddr_storage{});
  auto &s = *a.session;
  unique_ptr<SSL, decltype(&SSL_free)> peer(SSL_new(client.get()), SSL_free);
  require(bool(peer), "peer");
  SSL_set_connect_state(peer.get());
  SSL_set_options(peer.get(), SSL_OP_NO_QUERY_MTU);
  SSL_set_mtu(peer.get(), 1440);
  SSL_set_bio(peer.get(), BIO_new(BIO_s_mem()), BIO_new(BIO_s_mem()));
  for (int i = 0; i < 32; ++i) {
    SSL *src = i % 2 ? s.ssl.get() : peer.get();
    SSL *dst = i % 2 ? peer.get() : s.ssl.get();
    ERR_clear_error();
    int rc = SSL_do_handshake(src);
    int err = SSL_get_error(src, rc);
    require(rc == 1 || err == SSL_ERROR_WANT_READ || err == SSL_ERROR_WANT_WRITE,
            "memory handshake");
    char buf[4096];
    while ((rc = BIO_read(SSL_get_wbio(src), buf, sizeof buf)) > 0)
      require(BIO_write(SSL_get_rbio(dst), buf, rc) == rc, "BIO transfer");
    if (s.ready() && SSL_is_init_finished(peer.get())) {
      s.handshake.finish();
      return s;
    }
  }
  throw runtime_error("handshake iteration limit");
}

string step(const string &m) {
  if (u(m, 11) == 1) {
    auto k = slot(u(m, 20), u(m, 21));
    require(k != foreign, "unmanaged slot targeted");
    if (num(m, 16) == 1027) return "-" + k;
    require(num(m, 16) == 1024, "unexpected WLAN operation");
    return "+" + k;
  }
  require(u(m, 11) == 7, "unexpected command");
  if (num(m, 16) == 31) return "country" + to_string(u(m, 20));
  require(num(m, 16) == 37, "unexpected element");
  return to_string(num(m, 26));
}

void expect(Session &s, Steps expected) {
  Steps actual;
  for (const auto &m : s.q) actual.push_back(step(m));
  require(actual == expected, "unexpected queue");
  s.tick();
  require(s.sent && !s.q.empty(), "no outstanding command");
}

// Type 118 carries a second, compressed service list. Validate it
// independently of the individual WLAN frames, including slot numbering.
void checkWireless(const string &m, Inventory expected) {
  require(m.size() > 58, "short wireless payload");
  lzma_stream stream = LZMA_STREAM_INIT;
  require(lzma_alone_decoder(&stream, 1 << 20) == LZMA_OK, "LZMA decoder");
  uint8_t raw[66000];
  stream.next_in = reinterpret_cast<const uint8_t *>(m.data() + 58);
  stream.avail_in = m.size() - 58;
  stream.next_out = raw;
  stream.avail_out = sizeof raw;
  auto result = lzma_code(&stream, LZMA_FINISH);
  auto size = stream.total_out;
  lzma_end(&stream);
  require(result == LZMA_STREAM_END && size > 118, "invalid wireless payload");
  auto body = J::parse(raw + 118, raw + size);
  expected.erase(foreign);
  for (auto &row : body.at("wlan_serv")) {
    require(row.size() == 1, "bad service row");
    auto &service = *row.begin();
    int radio = number(val(service, "radio_id"), 1, 2);
    int index = number(val(service, "apIdx"), 0, 6);
    auto k = slot(radio, index + 1);
    require(expected.count(k) && expected.at(k) == val(service, "ssid"),
            "unexpected wireless service");
    expected.erase(k);
  }
  require(expected.empty(), "incomplete wireless service list");
}

void deliver(Inventory &ap, const string &m) {
  auto op = step(m);
  if (op == "118") checkWireless(m, ap);
  if (op[0] == '-') ap.erase(op.substr(1));
  if (op[0] == '+') ap[op.substr(1)] = m.substr(39, num(m, 18) - 19);
}

void acknowledge(Controller &ac, Inventory &ap, unsigned code = 0) {
  auto &s = *ac.aps.at(id).session;
  require(!s.q.empty() && s.sent, "ACK without command");
  const auto frame = s.q.front();
  bool wlan = u(frame, 11) == 1;
  auto reply = msg(wlan ? 2 : 8, u(frame, 12), tlv(33, word(code)), wlan);
  if (!code) deliver(ap, frame);
  auto pending = s.q.size();
  ac.control(id, reply);
  ac.control(id, reply); // duplicate, including after the last step
  require(s.q.size() == (code ? 0 : pending - 1), "wrong ACK progress");
}

void finish(Controller &ac, Inventory &ap) {
  auto &s = *ac.aps.at(id).session;
  for (unsigned i = 0; i < 16 && !s.q.empty(); ++i) acknowledge(ac, ap);
  require(s.q.empty() && s.configured && s.provisionResult == "confirmed",
          "queue did not converge");
}

void matrix(const string &path, bool modern) {
  const Config cfg = config(network(first, "New"), network(added, "Added"));
  const auto before = config(network(first, "Old"), network(stale, "Retired"))
                          .merge({"default"}, id);
  const auto after = cfg.merge({"default"}, id);
  Steps prefix, suffix{"+" + first, "+" + added};
  if (modern) {
    prefix = {"country1", "country2"};
    suffix.push_back("118");
  }
  suffix.push_back("57");
  auto plan = [&](bool replace, bool remove) {
    Steps q = prefix;
    if (replace) q.push_back("-" + first);
    if (remove) q.push_back("-" + stale);
    q.insert(q.end(), suffix.begin(), suffix.end());
    return q;
  };
  const auto initial = plan(true, true);
  const Inventory target{{first, "New"}, {added, "Added"}, {foreign, "External"}};
  const set<string> owned{first, added};
  for (size_t cut = 0; cut < initial.size(); ++cut) {
    for (string fault : {"not-delivered", "lost-ack", "acked", "rejected", "timeout"}) {
      Inventory ap{{first, "Old"}, {stale, "Retired"}, {foreign, "External"}};
      // Only the terminal (second) delete releases ownership.
      const size_t completed = cut + (fault == "acked");
      bool remove = completed < prefix.size() + 2;
      try {
        fs::remove(path);
        {
          Controller ac(cfg, path, "");
          auto &a = ac.aps[id];
          a.info = {{"identity", id}, {"model", modern ? "TL-XAP3000GI-PoE" : "TL-AP306I-PoE"}};
          a.adopted = true;
          a.driver = modern ? "modern" : "legacy";
          if (modern) a.country = "CN";
          a.desired = "off";
          a.managed.slots = {first, stale};
          ac.save();
          auto &s = connectAP(ac);
          s.started = true;
          ac.apply(id, before, after, true);
          expect(s, initial);
          for (size_t i = 0; i < cut; ++i) acknowledge(ac, ap);
          if (fault == "acked") acknowledge(ac, ap);
          if (fault == "lost-ack") deliver(ap, s.q.front());
          if (fault == "rejected") acknowledge(ac, ap, 3);
          if (fault == "timeout") {
            const string original = s.q.front();
            for (int retry = 0; retry < 5; ++retry) {
              require(!s.q.empty() && s.q.front() == original, "retry changed frame");
              s.sent = nowSec() - 5;
              s.tick();
            }
          }
          if (fault == "rejected" || fault == "timeout")
            require(s.q.empty() && !s.configured &&
                    s.provisionResult == (fault == "timeout" ? "timed_out" : "failed") &&
                    s.provisionFailure.at("completed") == cut, "failure attribution");
        } // discard the controller with no shutdown checkpoint
        for (int pass = 0; pass < 2; ++pass) {
          Controller ac(cfg, path, "");
          auto &a = ac.aps.at(id);
          auto expected = owned;
          if (remove) expected.insert(stale);
          require(a.managed.slots == expected, "incorrect durable ownership");
          auto &s = connectAP(ac);
          ac.control(id, msg(9, 1));
          expect(s, plan(false, remove));
          finish(ac, ap);
          require(ap == target && a.managed.slots == owned, "wrong recovered WLANs");
          remove = false;
          if (!pass) {
            // Reapply in the same session as well as on a fresh rejoin.
            // No retired slot may reappear, even in the type 118 payload.
            ac.apply(id, {}, after, true);
            expect(s, plan(false, false));
            finish(ac, ap);
            require(ap == target && a.managed.slots == owned, "reapply changed state");
          }
        }
      } catch (const exception &e) {
        throw runtime_error(initial[cut] + " " + fault + " " + e.what());
      }
    }
  }
  cout << (modern ? "Modern" : "Legacy") << " recovery: " << initial.size()
       << " steps x 5 cases passed" << endl;
}

void schedules(const string &path) {
  auto night = network(added, "Night");
  night["schedule"] = "7@22:00-06:00";
  night["slot_5g"] = slot(2, 3);
  fs::remove(path);
  Controller ac(config(network(first, "Day"), night), path, "");
  auto &a = ac.aps[id];
  a.info = {{"identity", id}};
  a.adopted = true;
  a.driver = "modern";
  auto &s = connectAP(ac);
  s.started = true;
  Inventory ap{{foreign, "External"}};
  constexpr time_t monday = 1704672000; // 2024-01-08 UTC
  auto at = [&](int minutes) { return Window::current(monday + minutes * 60); };
  a.minute = at(-121);
  ac.apply(id, {}, ac.cfg.merge(a.profiles, id, a.minute), true);
  expect(s, {"+" + first, "118"});
  ac.updateWindow(id, a, at(-120), 10);
  require(a.scheduleRetry && a.minute == at(-121), "busy boundary lost");
  finish(ac, ap);
  ac.updateWindow(id, a, at(0), 11);
  expect(s, {"+" + added, "+" + slot(2, 3), "118"});
  finish(ac, ap);
  ac.updateWindow(id, a, at(359), 12);
  require(s.q.empty(), "overnight reconfiguration");
  long monotonic = 13;
  for (int minute : {360, 359, 0, -1, -121, -120, 1440}) {
    bool open = minute >= -120 && minute < 360;
    bool changed = bool(ap.count(added)) != open;
    ac.updateWindow(id, a, at(minute), monotonic++);
    require(changed == !s.q.empty(), "redundant or missing clock transition");
    Rules rules;
    ac.cfg.merge(a.profiles, id, a.minute, &rules);
    for (auto &key : {added, slot(2, 3)})
      require(rules.at(key)->declines(id, at(minute)) == !open, "admission mismatch");
    if (!s.q.empty()) {
      string op = open ? "+" : "-";
      expect(s, {op + added, op + slot(2, 3), "118"});
      finish(ac, ap);
    }
    require(ap.count(added) == open && ap.count(slot(2, 3)) == open &&
            ap.at(first) == "Day" && ap.at(foreign) == "External", "clock jump");
  }
  // An opening missed while the AP is busy must not run after closing.
  ac.apply(id, {}, ac.cfg.merge(a.profiles, id, a.minute), true);
  expect(s, {"+" + first, "118"});
  ac.updateWindow(id, a, at(-1), monotonic++);
  require(a.scheduleRetry != 0, "missing deferral");
  finish(ac, ap);
  ac.updateWindow(id, a, at(360), monotonic++);
  require(!a.scheduleRetry && s.q.empty() && !ap.count(added), "stale opening");
  cout << "Overnight schedule and clock jumps passed" << endl;
}
} // namespace

int main(int argc, char **argv) {
  try {
    require(argc == 2 || (argc == 3 && string(argv[2]) == "churn"), "temporary directory required");
    string path = string(argv[1]) + "/fixture.json";
    require(!fs::exists(path) && !fs::exists(path + ".new"), "use a fresh test directory");
    if (argc == 3) {
      churn::run(path);
      return 0;
    }
    matrix(path, false);
    matrix(path, true);
    schedules(path);
  } catch (const exception &e) {
    cerr << "Recovery test failed: " << e.what() << endl;
    return 1;
  }
}

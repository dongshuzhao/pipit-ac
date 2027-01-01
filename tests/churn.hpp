// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "control.hpp"

namespace churn {
// Feed AP records into the real UDP dispatch path. Controller replies go
// to an ephemeral loopback socket. Each address is reused across identities.
struct Peer {
  sockaddr_storage remote{};
  int rx, tx;
  unique_ptr<SSL, decltype(&SSL_free)> client{nullptr, SSL_free};
  string hello, delayed;

  explicit Peer(const char *host) {
    int family = strchr(host, ':') ? AF_INET6 : AF_INET;
    remote.ss_family = family;
    void *address = family == AF_INET
      ? static_cast<void *>(&reinterpret_cast<sockaddr_in &>(remote).sin_addr)
      : static_cast<void *>(&reinterpret_cast<sockaddr_in6 &>(remote).sin6_addr);
    require(inet_pton(family, host, address) == 1, "loopback address");
    rx = socket(family, SOCK_DGRAM, 0);
    tx = socket(family, SOCK_DGRAM, 0);
    auto len = endpointSize(remote);
    auto p = reinterpret_cast<sockaddr *>(&remote);
    require(rx >= 0 && tx >= 0 && ::bind(rx, p, len) == 0 &&
            getsockname(rx, p, &len) == 0, "loopback socket");
  }
  ~Peer() { close(tx); close(rx); }
  void send(Controller &ac, const string &packet) {
    static auto server = serverContext("", true);
    ac.packet(tx, server.get(), packet, remote);
  }
  void discover(Controller &ac, const string &identity, const string &modelName = "TL-AP306I-PoE") {
    send(ac, msg(1, 1, tlv(20, byte1(0)) +
         tlv(38, word(0) + tlv(4, rawmac(identity))) + tlv(37, modelName)));
  }
  string outgoing() {
    char data[8192];
    int n = BIO_read(SSL_get_wbio(client.get()), data, sizeof data);
    require(n > 0, "missing client flight");
    return word(0x01000000) + string(data, n);
  }
  void begin() {
    static Context context(SSL_CTX_new(DTLS_client_method()), SSL_CTX_free);
    static const bool configured = [] {
      configureDtlsContext(context.get(), "1.0");
      return true;
    }();
    require(configured, "client DTLS version");
    client.reset(SSL_new(context.get()));
    require(bool(client), "client setup");
    SSL_set_connect_state(client.get());
    SSL_set_options(client.get(), SSL_OP_NO_QUERY_MTU);
    SSL_set_mtu(client.get(), 1440);
    SSL_set_bio(client.get(), BIO_new(BIO_s_mem()), BIO_new(BIO_s_mem()));
    ERR_clear_error();
    int rc = SSL_do_handshake(client.get());
    require(SSL_get_error(client.get(), rc) == SSL_ERROR_WANT_READ, "initial hello");
    hello = outgoing();
  }
  void drain(bool transfer) {
    char data[8192];
    for (int i = 0; i < 64; ++i) {
      int n = recv(rx, data, sizeof data, MSG_DONTWAIT);
      if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return;
      require(n > 4, "short datagram");
      if (transfer && data[0] == 1)
        require(BIO_write(SSL_get_rbio(client.get()), data + 4, n - 4) == n - 4, "flight");
    }
    throw runtime_error("too many datagrams");
  }
  void establish(Controller &ac, const string &identity) {
    drain(false);
    auto &a = ac.aps.at(identity);
    require(a.discovered(remote, nowSec()), "missing fresh discovery");
    auto previous = a.epoch;
    send(ac, hello);
    require(a.session && a.epoch > previous && sameEndpoint(a.session->remote, remote),
            "incorrect endpoint chosen");
    for (int i = 0; i < 16; ++i) {
      drain(true);
      ERR_clear_error();
      int rc = SSL_do_handshake(client.get());
      int err = SSL_get_error(client.get(), rc);
      require(rc == 1 || err == SSL_ERROR_WANT_READ, "DTLS client handshake");
      if (BIO_ctrl_pending(SSL_get_wbio(client.get()))) send(ac, outgoing());
      if (rc == 1 && a.online()) return;
    }
    throw runtime_error("handshake limit");
  }
  string seal(const string &data) {
    require(SSL_write(client.get(), data.data(), data.size()) == int(data.size()), "client write");
    return outgoing();
  }
};

// A trigger with no neighbor entries still carries station rows.
using TriggerRows = vector<pair<string, unsigned>>;
string trigger(unsigned radio, const TriggerRows &rows) {
  string body = byte1(radio) + hexbin("28a2") + word(rows.size());
  for (const auto &[addr, wlan] : rows)
    body += rawmac(addr) + byte1(wlan) + hexbin("bf0100");
  return tlv(37, word(0x12345678) + be(0) + tlv(88, body));
}

// Exercise the same poll handlers as the daemon, without relying on sleeps.
void pressure(Controller &ac, const string &owner, const string &station) {
  Subscribers streams;
  ControlPeers rpc;
  auto open = [&](string request) {
    int ends[2], bytes = 4096;
    require(socketpair(AF_UNIX, SOCK_STREAM, 0, ends) == 0, "local pair");
    require(setsockopt(ends[0], SOL_SOCKET, SO_SNDBUF, &bytes, sizeof bytes) == 0);
    rpc.acceptPeer(ends[0]);
    require(write(ends[1], request.data(), request.size()) == ssize_t(request.size()));
    return ends[1];
  };
  auto pump = [&]() {
    vector<pollfd> fds;
    rpc.prepare(fds);
    require(poll(fds.data(), fds.size(), 0) >= 0);
    rpc.service(fds.data(), ac, streams);
  };
  // One immutable reply for all status requests ready together, with a
  // barrier at an intervening operation and fresh state on the next turn.
  {
    const string query = "{\"method\":\"status\"}\n";
    FD first(open(query)), second(open(query)), barrier(open("{\"method\":\"associations\"}\n")),
       last(open(query));
    pump();
    auto saved = rpc.peers.at(0).snapshot;
    require(saved && rpc.peers.at(1).snapshot == saved &&
            rpc.peers.at(2).replying && !rpc.peers.at(3).replying, "status batch boundary");
    ac.station(owner, {Evidence::Address,station,0,0,nullptr,"192.0.2.77",77});
    pump();
    auto fresh = rpc.peers.back().snapshot;
    require(fresh && fresh != saved && saved->find("192.0.2.77") == string::npos &&
            fresh->find("192.0.2.77") != string::npos, "snapshot reused after AP update");
  }
  pump();
  require(rpc.peers.empty(), "closed batch retained");
  FD partial(open("{")), watch(open("{\"method\":\"watch\"}\n"));
  pump();
  pump();
  require(streams.readers.size() == 1, "incomplete request stalled watcher");
  ac.publish = [&](J data) { streams.publish(data); };
  auto &history = ac.history;
  history.persistent = true;
  auto current = ac.sequence;
  const auto addr = [](int i) { return mac(hexbin("0200")+word(i+256)); };
  const auto generation = ac.clients.at(station).generation;
  const J rates = J::array({J{{"up_kbps", 42}, {"down_kbps", 31}}});
  for (int i = 0; i < 4095; ++i) {
    ac.station(owner, {Evidence::Sample, addr(i), 1, 1});
    if (i % 16 == 0) {
      history.record(owner, rates);
      history.flush();
    }
  }
  require(!fs::exists(history.path) && history.dirty, "premature history checkpoint");
  history.checkpoint -= 3601;
  history.flush();
  require(!history.dirty && fs::exists(history.path), "missing hourly checkpoint");
  // Keep the original inode open through a hard link to detect replacements.
  auto original = history.path+".first";
  fs::create_hard_link(history.path, original);
  history.add(history.samples.back());
  history.flush(true);
  require(fs::equivalent(original, history.path), "duplicate wrote history");
  history.add({owner,time(nullptr),17,23});
  history.forget("02:00:00:00:00:ff");
  require(history.dirty && fs::equivalent(original, history.path), "unrelated checkpoint");
  history.forget(owner);
  require(!history.dirty && J::parse(ifstream(history.path)).empty(), "forgotten history persisted");

  ac.station(owner, {Evidence::Sample, addr(4095), 1, 1});
  require(!ac.clients.count(addr(4095)), "sample displaced client");
  ac.station(owner, {Evidence::Leave, addr(4094), 1, 1});
  for (int i = 4095; i < 4159; ++i) {
    ac.station(owner, {Evidence::Join, addr(i), 1, 1});
    require(ac.clients.size() == 4096 && ac.clients.at(addr(i)).mapped &&
            !ac.clients.count(addr(i-1)), "retained row blocked join");
    ac.station(owner, {Evidence::Leave, addr(i), 1, 1});
  }
  ac.station(owner, {Evidence::Join, addr(4159), 1, 1});
  require(ac.clients.at(station).generation == generation &&
          ac.associations().at("associations").size() == 2, "live owner displaced");
  auto &reader = streams.readers.at(0);
  auto &pending = reader.pending;
  size_t bytes = pending.size();
  // Maximal station count against a full client map and a backed-up watch.
  // Only two rows have confirmed bindings. The other 198 are samples.
  TriggerRows stations{{station,1},{addr(4159),1}};
  for (int i = 0; i < 198; ++i) stations.emplace_back(addr(i),1);
  ac.control(owner,msg(9,55,trigger(1,stations)));
  require(ac.sequence == current+129 && pending.size() == bytes && !history.dirty &&
          ac.clients.at(station).generation == generation, "trigger changed watch or history");
  streams.flush(ac);
  require(reader.offset && reader.offset < bytes, "watch did not back up");
  char chunk[16384];
  for (int i = 0; reader.offset < bytes/2 && i < 32; ++i) {
    require(recv(watch, chunk, sizeof chunk, MSG_DONTWAIT) > 0);
    streams.flush(ac);
  }
  require(reader.offset >= bytes/2, "watch drain");
  auto tail = pending.substr(reader.offset);
  streams.publish({{"type","test"}});
  require(streams.readers.size() == 1 && !reader.offset &&
          pending == tail+"{\"type\":\"test\"}\n", "watch prefix not reclaimed");
  streams.publish({{"test",string(2u<<20,'x')}});
  require(streams.readers.empty(), "lagging watch retained");
  ac.publish = {};
  require(ac.sequence == current+129, "unexpected churn transitions");

  FD slow(open("{\"method\":\"status\"}\n"));
  FD twin(open("{\"method\":\"status\"}\n"));
  pump();
  require(rpc.peers.back().snapshot && rpc.peers.back().snapshot.use_count() == 2,
          "large snapshot duplicated");
  shutdown(twin, SHUT_RDWR);
  pump();
  pump();
  auto &blocked = rpc.peers.back();
  auto length = blocked.payload().size();
  require(blocked.sent && blocked.sent < length, "expected backpressure");
  FD fast(open("{\"method\":\"associations\"}\n"));
  pump();
  pump();
  char buf[16384];
  auto n = recv(fast, buf, sizeof buf, MSG_DONTWAIT);
  require(n > 0 && buf[n-1] == '\n' &&
          J::parse(string(buf,n)).at("associations").size() == 2, "healthy reader stalled");
  string reply;
  for (int i = 0; i < 2048; ++i) {
    n = recv(slow, buf, sizeof buf, MSG_DONTWAIT);
    if (!n) break;
    require(n > 0, "stalled drain");
    reply.append(buf, n);
    pump();
  }
  require(!n && reply.size() == length && reply.back() == '\n', "short status");
  size_t rows = 0;
  auto status = J::parse(reply);
  bool observed = false;
  for (auto &ap : status.at("devices")) {
    rows += ap.at("stations").size();
    if (ap.at("identity") == owner) {
      const auto &report = ap.at("neighbor_reports").at(0);
      observed = report.at("source_match") == 2 && report.at("source_elsewhere") == 0 &&
                 report.at("source_unknown") == 198;
    }
  }
  require(observed, "missing trigger counts under backpressure");
  require(rows == 4096 && status.at("events").size() == 40 &&
          ac.journal.retained() == EventJournal::capacity, "incomplete status rows");
  for (auto &p : rpc.peers) p.deadline = 0;
  pump();
  require(rpc.peers.empty(), "stalled reader leak");
  cout << "4096 rows, " << length << " status bytes, " << bytes
       << " watch bytes, 256 history reports passed" << endl;
}

void run(const string &path) {
  const string ids[] = {"02:00:00:00:00:01","02:00:00:00:00:02","02:00:00:00:00:03"};
  const string station = "02:00:00:00:00:10";
  const auto join = msg(9, 4, tlv(37, word(0x12345678) + be(2) +
      tlv(2, be(257) + rawmac(station) + word(0xffffffb0) + word(0))));
  Config cfg(J::parse(R"([{"type":"controller","interface":"lo","ipv6":1},
    {"type":"wlan","profile":"default","slot":"radio1_wlan1","ssid":"Test","key":"example-only"}])"));
  J devices = J::object();
  for (auto &id : ids)
    devices[id] = {{"info", {{"identity",id},{"source_ip","127.0.0.2"}}},
                   {"driver","legacy"},{"profiles", {"default"}}};
  saveFile(path, J({{"version",2},{"devices",devices}}).dump());
  Controller ac(cfg, path, hexbin("7f000001"));
  Peer left("127.0.0.2"), right("127.0.0.3"), six("::1");
  Peer *peers[] = {&left, &right, &six};
  left.begin();
  left.send(ac, left.hello);
  for (auto &d : ac.status().at("devices").get<vector<J>>())
    require(d.at("awaiting_discovery") == true && !d.contains("source_ip") && !d.contains("dtls"), "restored stale address");
  // No pending AP, adopted or otherwise, can resolve a shared IP.
  left.discover(ac, ids[0]);
  left.discover(ac, ids[1]);
  ac.aps.at(ids[1]).adopted = false;
  left.send(ac, left.hello);
  require(!ac.aps.at(ids[0]).session, "pending address conflict ignored");
  ac.aps.at(ids[1]).adopted = true;
  left.send(ac, left.hello);
  require(!ac.aps.at(ids[0]).session && !ac.aps.at(ids[1]).session, "ambiguous admission");
  right.discover(ac, ids[1]);
  auto &first = ac.aps.at(ids[0]);
  first.discoveryPorts.add(byte1(2));
  require(first.portInventory(nowSec(),false).at("discovery") == 2, "missing discovery port hint");
  ac.aps.at(ids[0]).hints[0].seen -= 121;
  require(first.portInventory(nowSec(),false).at("count").is_null(), "expired discovery port hint");
  left.send(ac, left.hello);
  require(!ac.aps.at(ids[0]).session, "expired discovery admitted");
  map<string, unsigned> expected;
  for (int round = 0; round < 6; ++round) {
    for (int i = 0; i < 3; ++i) {
      auto &p = *peers[i];
      p.begin();
      p.discover(ac, ids[(i + round) % 3]);
    }
    // The other address family can report last for the same board.
    // The IPv6 peer must remain reachable through its earlier discovery.
    Peer alternate("127.0.0.4"), otherPort("127.0.0.2");
    alternate.discover(ac, ids[(2 + round) % 3]);
    for (int i = 0; i < 3; ++i) {
      auto &p = *peers[i];
      const auto &id = ids[(i + round) % 3];
      if (i == 2) {
        // A delayed first flight arrives on the IPv4 route before IPv6.
        alternate.send(ac, left.hello);
        ++expected[id];
        auto &pending = ac.aps.at(id).session;
        require(pending && pending->handshake.waitingForCookie, "missing pending challenge");
      }
      ++expected[id];
      try {
        p.establish(ac, id);
      } catch (const exception &e) {
        throw runtime_error("round " + to_string(round) + " endpoint " + to_string(i) + " " + e.what());
      }
      auto &a = ac.aps.at(id);
      auto epoch = a.epoch;
      auto &s = *a.session;
      p.send(ac, p.hello);
      // Replay only on a route already owned by the established AP.
      if (i == 0) otherPort.send(ac, p.hello);
      if (i == 2) alternate.send(ac, p.hello);
      if (!p.delayed.empty()) p.send(ac, p.delayed);
      require(a.epoch == epoch && a.online() && !s.started, "stale flight accepted");
      // Isolate lifetime from decoding (covered by the daemon fixtures).
      // A new session, even at the old endpoint, starts without a count.
      require(a.portInventory(nowSec(),false).at("count").is_null(), "inherited Ethernet count");
      s.joinPorts.emplace().add(byte1(i));
      require(a.portInventory(nowSec(),false).at("join") == i &&
              a.portInventory(nowSec(),true).at("join").is_null(), "incorrect Ethernet session");
      p.send(ac, p.seal(msg(9, 1)));
      s.tick();
      require(s.q.size() == 1 && num(s.q.front(),16) == 1024, "missing WLAN");
      p.send(ac, p.seal(msg(2, u(s.q.front(),12), tlv(33, word(0)), true)));
      require(s.configured && s.q.empty(), "provisioning failed");
      p.delayed = p.seal(join);
    }
    for (int i = 0; i < 3; ++i) {
      auto &p = *peers[i];
      const auto &owner = ids[(i + round) % 3];
      p.send(ac, p.seal(join));
      auto generation = ac.clients.at(station).generation;
      auto &other = ids[(i + round + 1) % 3];
      ac.station(other, {Evidence::Leave, station, 1, 1});
      ac.station(other, {Evidence::Join, station, 1, 4});
      ac.station(other, {Evidence::Sample, station, 1, 1});
      auto live = ac.associations().at("associations");
      require(live.size() == 1 && live[0]["ap"] == owner &&
              live[0]["generation"] == generation &&
              live[0]["session"] == ac.aps.at(owner).epoch, "stale ownership");
    }
    if (round == 0) {
      bool limited = false;
      try {
        ac.statusLine(128);
      } catch (const runtime_error &e) {
        limited = string(e.what()) == "Response too large";
      }
      require(limited, "status exceeded configured limit");
      auto wire = J::parse(ac.statusLine(ControlPeers::limit));
      auto tree = ac.status();
      for (auto *snapshot : {&wire, &tree}) {
        for (auto &session : snapshot->at("sessions")) session.erase("idle_seconds");
        for (auto &ap : snapshot->at("devices"))
          for (auto &row : ap.at("stations")) {
            row.erase("age");
            row.erase("signal_age");
            if (row.contains("movement")) row["movement"].erase("age");
          }
      }
      require(wire == tree, "socket status differs from in-process snapshot");
    }
    if (round == 5) pressure(ac, ids[1], station);
    for (auto &[id, a] : ac.aps) {
      require(a.online() && a.attempts == expected.at(id), "peer displaced");
      a.session->last = nowSec() - 121;
      require(a.portInventory(nowSec(),false).at("join").is_null(), "stale Ethernet Join");
    }
    ac.tick();
    require(ac.associations().at("associations").empty(), "binding survived expiry");
    for (auto *p : peers) p->send(ac, p->hello);
    for (auto &[id, a] : ac.aps)
      require(!a.session && a.attempts == expected.at(id) &&
              a.portInventory(nowSec(),false).at("count").is_null(), "expired peer reclaimed");
    require(ac.aps.size() == 3 && ac.clients.size() == (round == 5 ? 4096u : 1u) &&
            ac.journal.retained() <= EventJournal::capacity,
            "churn grew inventory");
  }
  cout << "18 sessions and 6 crossed handshakes across 6 dual-stack rotations passed" << endl;
}
} // namespace churn

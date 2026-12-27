// SPDX-License-Identifier: GPL-3.0-only
// Linux-only measurement fixture. No radio or transport timing assumptions.
#include "control.hpp"
#include "memory-peer.hpp"

long memory(const string &field) {
  ifstream in("/proc/self/status");
  string line;
  while (getline(in, line))
    if (line.find(field + ":") == 0) return stol(line.substr(field.size()+1));
  throw runtime_error("Linux process memory counters unavailable");
}

int main(int argc, char **argv) {
  try {
    require(argc == 3);
    int count = stoi(argv[2]);
    require(count == 128 || count == 1024 || count == 4096);
    Config cfg(J::parse(R"([{"type":"controller","interface":"lo"},
      {"type":"wlan","profile":"default","slot":"radio1_wlan1","ssid":"Office \"A\"","key":"example-only"}])"));
    Controller ac(cfg, string(argv[1])+"/metrics.json", hexbin("7f000001"));
    long empty = memory("VmRSS");
    for (int base = 0; base < count; base += 64) {
      string id = mac(hexbin("0201")+word(base+1));
      auto &ap = ac.aps[id];
      ap.info = {{"identity",id}};
      ap.driver = "modern";
      ap.adopted = true;
      auto &session = connectAP(ac,id);
      session.remote.ss_family = AF_INET;
      reinterpret_cast<sockaddr_in &>(session.remote).sin_addr.s_addr = htonl(0xc0000201 + base/64);
      session.configured = true;
      EventBatch batch(msg(9,1), [](const StationEvent &) { return false; });
      string metrics = word(64), addresses = word(128);
      for (int j = 1; j <= 64; ++j) {
        string addr = hexbin("0200")+word(base+j);
        require(batch.report(2, be(257)+addr+word(-52)+word(0)));
        metrics += addr+hexbin("01010204ca02")+be(866)+word(255)+be(31)+
                   be(0x0301)+word(128+j)+word(5200+j)+word(320)+word(13000);
        addresses += addr+hexbin("01c00002")+char(j)+addr+hexbin("0220010db80000000000000000")+word(base+j);
        ac.aliases[mac(addr)] = "Office device "+to_string(base+j);
      }
      require(batch.report(82,metrics) && batch.report(77,addresses));
      for (auto &e : batch.events) ac.station(id,e);
    }
    require(int(ac.clients.size()) == count);
    ControlPeers rpc;
    Subscribers streams;
    int pair[2], size = 4096;
    require(socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == 0);
    FD reader(pair[1]);
    require(setsockopt(pair[0], SOL_SOCKET, SO_SNDBUF, &size, sizeof size) == 0);
    rpc.acceptPeer(pair[0]);
    string request = "{\"method\":\"status\"}\n";
    require(write(reader,request.data(),request.size()) == ssize_t(request.size()));
    auto pump = [&]() {
      vector<pollfd> fds;
      rpc.prepare(fds);
      require(poll(fds.data(),fds.size(),0) > 0);
      rpc.service(fds.data(),ac,streams);
    };
    auto live = memory("VmRSS"), before = memory("VmHWM");
    auto start = chrono::steady_clock::now();
    pump();
    auto elapsed = chrono::steady_clock::now()-start;
    auto length = rpc.peers.at(0).payload().size();
    cout << count << " rows, " << length << " bytes, "
         << chrono::duration_cast<chrono::milliseconds>(elapsed).count()
         << " ms, KiB RSS empty/live " << empty << "/" << live
         << ", HWM before/after " << before << "/" << memory("VmHWM") << endl;
    require(length > size_t(count)*450, "unexpected status size");
    string reply;
    reply.reserve(length);
    for (int i = 0; !rpc.peers.empty() && i < 2048; ++i) {
      pump();
      char buf[16384];
      auto n = recv(reader,buf,sizeof buf,MSG_DONTWAIT);
      require(n > 0,"reader stalled");
      reply.append(buf,n);
    }
    require(rpc.peers.empty() && reply.size()==length && reply.back()=='\n');
    auto result = J::parse(reply);
    int seen = 0;
    for (auto &ap : result.at("devices")) {
      require(ap.at("stations").size()==64);
      for (auto &s : ap.at("stations")) {
        require(s.at("metrics").at("rate_mbps")==866 && s.at("rssi")==-54 &&
                s.at("ssid")=="Office \"A\"" && s.at("ip").get<string>().find("192.0.2.")==0 &&
                s.at("ipv6").get<string>().find("2001:db8:")==0 && s.at("mapped")==true, "station mismatch");
        ++seen;
      }
    }
    require(seen == count);
  } catch (const exception &e) {
    cerr << "Metrics test failed: " << e.what() << endl;
    return 1;
  }
}

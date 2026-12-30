// SPDX-License-Identifier: GPL-3.0-only
// Included by the recovery fixture to use its Modern queue and AP model.
// Only station reports enter Controller. Decisions live in roaming.js.
#pragma once

// Use the existing single-link codecs even for reports that must have no
// effect. A dropped or malformed event would give a false pass there.
string roamingReport(int sequence, int type, const string &addr, int index, int signal) {
  const string service = be(256+index), raw = rawmac(addr);
  string value = service + raw;
  if (type == 2) value += word(signal) + word(0);
  else if (type == 138) value += word(signal) + byte1(1) + word(0);
  else if (type == 82)
    value = word(1) + raw + service + be(0) + byte1(signal) + string(27,0);
  else require(type == 3, "unsupported station report");
  auto packet = msg(9,sequence,tlv(37,word(0x12345678) + be(type) + tlv(type,value)));
  EventBatch decoded(packet,[](const StationEvent &) { return false; });
  require(decoded.events.size() == 1, "missing station report");
  const auto &event = decoded.events.front();
  const auto kind = type == 3 ? Evidence::Leave : type == 82 ? Evidence::Sample : Evidence::Join;
  require(event.kind == kind && event.codec == type && event.addr == addr &&
          event.radio == 1 && event.network == index && event.reassociated == (type == 138) &&
          (type == 3 || event.rssi == signal), "wrong station report");
  return packet;
}

void roamingTimeline(const string &path) {
  char input[8193];
  cin.read(input, sizeof input);
  require(cin.eof() && cin.gcount() < int(sizeof input), "roaming input limit");
  const auto script = J::parse(input, input + cin.gcount());
  const auto &builds = script.at("builds"), &steps = script.at("reports");
  require(builds.is_array() && builds.size() == 3 && steps.is_array() &&
          !steps.empty() && steps.size() <= 40, "roaming fixture size");
  const auto registry = J::parse(ifstream(
      "luci-app-pipit/htdocs/luci-static/resources/pipit/roaming-profiles.json"));
  require(registry.at("controller") == "r5010", "wrong controller profile");
  auto ap = [](int n) { return mac(hexbin("0201") + word(n)); };
  auto station = [](int n) { return mac(hexbin("0202") + word(n)); };
  J rows = J::array({J{{"type","controller"},{"interface","lo"}}});
  J group = J::array();
  map<string,int> owners, clients;
  for (int n = 1; n <= 7; ++n) clients[station(n)] = n;
  for (int n = 1; n <= 3; ++n) {
    owners[ap(n)] = n;
    auto net = network(slot(1,n),"Common");
    net["aps"] = J::array({ap(n)});
    net["vlan"] = 19;
    rows.push_back(net);
    group.push_back({{"device",n-1},{"slot",slot(1,n)}});
  }
  Controller ac(Config(rows),path,hexbin("7f000001"));
  for (int n = 1; n <= 3; ++n) {
    const auto key = ap(n);
    auto &a = ac.aps[key];
    for (const auto &p : registry.at("profiles"))
      if (p.at("id") == builds.at(n-1))
        a.info = {{"identity",key},{"model",p.at("model")},{"hardware",p.at("revision")},
                  {"firmware",p.at("firmware")}};
    require(!a.info.is_null(), "missing wired profile");
    a.driver = "modern";
    a.adopted = true;
    a.epoch = ++ac.generation;
    auto &s = connectAP(ac,key);
    s.remote.ss_family = AF_INET;
    s.last = nowSec();
    ac.control(key,msg(9,1));
    expect(s,plan(true,{"+"+slot(1,n)}));
    Inventory configured;
    finish(ac,configured,key);
    require(configured == Inventory{{slot(1,n),"Common"}}, "wrong simulated WLAN");
  }

  // Check consecutive watch generations and the independent journal,
  // including the old AP and both slot numbers, before anonymizing.
  J changes = J::array(), history = J::array();
  map<string,J> live;
  ac.publish = [&](J e) {
    const string addr = e.at("mac"), key = e.at("ap");
    const int to = owners.at(key);
    const bool moved = live.count(addr);
    require(e.at("type") == (moved ? "move" : "join") &&
            e.at("sequence") == history.size()+1 && e.at("slot") == slot(1,to) &&
            e.at("session") == ac.aps.at(key).epoch, "unexpected station notification");
    int from = 0;
    if (moved) {
      const auto &prior = live.at(addr);
      from = owners.at(prior.at("ap"));
      require(from != to && e.at("previous_ap") == prior.at("ap") &&
              e.at("previous_slot") == prior.at("slot") &&
              e.at("previous_generation") == prior.at("generation") &&
              e.at("generation") > prior.at("generation"), "stale move notification");
    }
    live[addr] = e;
    history.push_back({clients.at(addr),from,to});
    changes.push_back(history.back());
  };
  J snapshots = J::array();
  int sequence = 1;
  for (const auto &step : steps) {
    require(step.is_array() && step.size() <= 7, "station batch limit");
    changes.clear();
    for (const auto &row : step) {
      require(row.is_array() && row.size() == 5 && sequence < 64, "station report limit");
      for (const auto &v : row) require(v.is_number_integer() && v >= -110 && v <= 138);
      int type = row[0], owner = row[1], client = row[2], index = row[3], signal = row[4];
      require(owner >= 1 && owner <= 3 && client >= 1 && client <= 7 &&
              index >= 1 && index <= 7 && (type == 3 ? signal == 0 : signal < 0));
      const auto &elements = ac.aps.at(ap(owner)).session->elements;
      const unsigned before = elements.count(type) ? elements.at(type) : 0;
      ac.control(ap(owner),roamingReport(++sequence,type,station(client),index,signal));
      require(elements.at(type) == before+1, "station event skipped");
    }

    const auto status = ac.status(), bindings = ac.associations();
    const auto &check = status.at("roaming_preflight");
    require(check.at("state") == "candidate" && check.at("groups") == J::array({group}) &&
            check.at("issues").empty(), "incompatible APs");
    require(bindings.at("sequence") == history.size() && live.size() == 7 &&
            bindings.at("associations").size() == live.size(), "unexpected binding count");
    set<string> seen;
    for (const auto &b : bindings.at("associations")) {
      const string addr = b.at("mac");
      require(seen.insert(addr).second, "duplicate client");
      for (auto field : {"ap","session","slot","generation","ssid","vlan"})
        require(b.at(field) == live.at(addr).at(field), "binding diverged from watch");
    }
    J stations = J::array(), counts = J::array();
    for (int n = 1; n <= 3; ++n) {
      const auto &d = status.at("devices").at(n-1);
      const auto &s = *ac.aps.at(ap(n)).session;
      require(d.at("identity") == ap(n) && !d.contains("roaming_join") &&
              s.q.empty() && !s.rejected && !s.declined, "unexpected AP state");
      counts.push_back(d.at("stations").size());
      for (const auto &c : d.at("stations")) {
        const string addr = c.at("mac");
        require(seen.erase(addr) == 1 && c.at("mapped") && c.at("evidence") == "join" &&
                c.at("slot") == slot(1,n) && live.at(addr).at("ap") == ap(n) &&
                c.at("generation") == live.at(addr).at("generation"), "incorrect station owner");
        int previous = 0, moves = 0;
        if (c.contains("movement")) {
          const auto &m = c.at("movement");
          previous = owners.at(m.at("ap"));
          moves = m.at("count");
          require(m.at("slot") == slot(1,previous), "wrong previous service");
        }
        stations[clients.at(addr)-1] = {n,c.at("generation"),c.at("rssi"),previous,moves,c.at("reassociated")};
      }
    }
    require(seen.empty(), "binding missing from status");
    const auto page = ac.call({{"method","events"}});
    size_t pending = history.size();
    for (const auto &e : page.at("events")) {
      if (e.at("code") != "client.join" && e.at("code") != "client.move") continue;
      int to = owners.at(e.at("ap"));
      int from = e.at("code") == "client.move" ? owners.at(e.at("previous_ap")) : 0;
      require(pending && history.at(--pending) == J::array({clients.at(e.at("client")),from,to}) &&
              e.at("slot") == slot(1,to) && (!from || e.at("previous_slot") == slot(1,from)),
              "movement history diverged");
    }
    require(!pending, "missing movement history");
    snapshots.push_back({{"stations",stations},{"counts",counts},{"changes",changes}});
  }
  cout << snapshots.dump() << endl;
}

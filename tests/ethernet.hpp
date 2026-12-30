// SPDX-License-Identifier: GPL-3.0-only
// Internal evidence can be varied here, never via a public draft.
void ethernetPreflight() {
  using namespace ethernet;
  const PortProfile test{"fixture", "1", "lab", 0, 2, 67, false};
  const Binding target{"fixture", "first", 5, &test};
  const auto inventory = ethernetPorts(2, nullptr, 2, false);
  const Setting lan{Mode::Default}, unused{Mode::Unused};
  const Baseline base{target, 10, 67, {{1, 2, true, true, false}, {2, 1, true, true, true}},
                      {{Mode::Access, 20}, lan, unused, unused}, true};
  const string draft = R"([{"type":"ethernet_port","ap":"fixture","jack":1,"mode":"access","vlan":100}])";
  auto blocked = [](const J &r, const string &reason) {
    require(r == J{{"state","blocked"},{"reason",reason},{"synthetic",false},{"delivery","none"}},
            "incorrect Ethernet veto: " + reason);
  };
  auto edit = [&](auto mutate, const string &reason) {
    auto b = base;
    mutate(b);
    blocked(preview(target, inventory, &b, 20, draft), reason);
  };
  require(preview(target, inventory, &base, 40, draft).at("changes") == J::array({1}),
          "Ethernet preview missing");
  blocked(preview(target, inventory, &base, 41, draft), "stale_baseline");
  blocked(preview(target, inventory, &base, 9, draft), "stale_baseline");
  blocked(preview(target, inventory, nullptr, 20, draft), "unverified_mapping");
  for (const auto &bad : {ethernetPorts(nullptr, 2, 2, false), ethernetPorts(0, nullptr, 2, false),
                          ethernetPorts("invalid", 2, 2, false), ethernetPorts("duplicate", 2, 2, false),
                          ethernetPorts(2, "invalid", 2, false), ethernetPorts(2, 1, 2, false),
                          ethernetPorts(2, 2, 2, true), ethernetPorts(2, 2, nullptr, false)})
    blocked(preview(target, bad, &base, 20, draft), "check_inventory");

  edit([](auto &b){ b.owner.ap = "another"; }, "baseline_changed");
  edit([](auto &b){ b.owner.instance = "second"; }, "baseline_changed");
  edit([](auto &b){ ++b.owner.session; }, "baseline_changed");
  const PortProfile changed{"fixture", "1", "different", 0, 2, 67, false};
  edit([&](auto &b){ b.owner.profile = &changed; }, "baseline_changed");
  edit([](auto &b){ b.verifiedSubtype = 48; }, "unverified_format");
  edit([](auto &b){ b.jacks.pop_back(); }, "incomplete_baseline");
  edit([](auto &b){ b.slots.pop_back(); }, "incomplete_baseline");
  edit([](auto &b){ b.jacks[1].slot = 2; }, "unsafe_map");
  edit([](auto &b){ b.jacks[1].number = 1; }, "unsafe_map");
  edit([](auto &b){ b.jacks[0].front = false; }, "unsafe_map"); // uplink
  edit([](auto &b){ b.jacks[1].front = false; }, "unsafe_map"); // reserved management jack
  edit([](auto &b){ b.jacks[0].access = false; }, "access_unverified");
  edit([](auto &b){ b.slots[0] = {}; }, "incomplete_baseline");
  edit([](auto &b){ b.slots[0].vlan = 4095; }, "incomplete_baseline");
  edit([](auto &b){ b.slots[2] = {Mode::Default}; }, "unknown_unused_slot");
  edit([](auto &b){ b.slots[3].vlan = 10; }, "unknown_unused_slot");
  edit([](auto &b){ b.preserveUnused = false; }, "unknown_unused_slot");

  // The inverse must remain legal for the same map after a session rotation.
  // Vary the trusted evidence internally, outside the trace and draft schemas.
  {
    using namespace rehearsal;
    const auto next = project(base, {{2, {Mode::Access, 100}}});
    Reading current{base, inventory, 20};
    current.base.slots = next.slots;
    current.base.observed = 11;
    ++current.base.owner.session;
    checkRestore(current.base.owner, current, next, base);
    auto veto = [&](auto mutate, const string &reason) {
      auto sample = current;
      mutate(sample);
      try {
        checkRestore(sample.base.owner, sample, next, base);
      } catch (const runtime_error &e) {
        require(e.what() == reason, "incorrect Ethernet restore veto");
        return;
      }
      throw runtime_error("unsafe Ethernet restore");
    };
    veto([](auto &r){ r.base.owner.instance = "replacement"; }, "target_changed");
    veto([&](auto &r){ r.base.owner.profile = &changed; }, "target_changed");
    veto([](auto &r){ swap(r.base.jacks[0].slot, r.base.jacks[1].slot); }, "mapping_changed");
    veto([](auto &r){ r.base.jacks[1].front = false; }, "mapping_changed");
    veto([](auto &r){ r.base.jacks[1].access = false; }, "mapping_changed");
    veto([](auto &r){ r.base.preserveUnused = false; }, "mapping_changed");
    veto([](auto &r){ r.base.slots[0].vlan = 77; }, "map_conflict");
    veto([](auto &r){ r.inventory["conflict"] = true; }, "check_inventory");
    veto([](auto &r){ r.now = 42; }, "stale_baseline");
  }

  // Three jacks still require the entire four-slot baseline.
  auto three = test;
  three.count = 3;
  auto b = base;
  b.owner.profile = &three;
  b.jacks.push_back({3, 4, true, true, false});
  b.slots[3] = lan;
  auto threePorts = ethernetPorts(3, 3, 3, false);
  const auto r = preview(b.owner, threePorts, &b, 20, draft);
  require(r.at("ports").size() == 3 && r.at("preserved_slots") == J::array({3}), "missing slot");
  three.subtype = b.verifiedSubtype = 48;
  blocked(preview(b.owner, threePorts, &b, 20, draft), "unverified_format");

  // Check the actual AC reply, independent of any AP-request flags.
  const auto reply = handshakeReply(3, 1, string(4, 0), true);
  require(responseIptv(reply) == true && !responseIptv(reply.substr(0, reply.size()-1)).has_value() &&
          !responseIptv(handshakeReply(5, 1, string(4, 0), true)).has_value(), "AC Join Response flag");
  auto check = [&](const char *modelName, const char *hardware, const char *build,
                   unsigned count, const char *reason) {
    J info{{"model", modelName}, {"hardware", hardware}, {"firmware", build}};
    const auto *profile = portProfile(info);
    require(profile && profile->count == count && profile->subtype == (count == 1 ? 48u : 67u),
            "missing exact port profile");
    info["firmware"] = string(build) + "x";
    require(!portProfile(info), "related image qualified");
    Binding actual = target;
    actual.profile = profile;
    blocked(preview(actual, ethernetPorts(count, count, count, false), nullptr, 20, draft), reason);
  };
  check("TL-AP306I-PoE", "3.0", "1.0.6 Build 20200813 Rel.54798", 2, "join_response_iptv");
  check("TL-XAP3000GI-PoE", "1.0", "1.0.13 Build 20211209 Rel.59759", 1, "unverified_mapping");
  check("TL-XAP3000GI-PoE 易展版", "2.0", "1.0.3 Build 20230209 Rel.37843", 1, "unverified_mapping");
  cout << "Ethernet baseline, scope and Join Response checks passed" << endl;
}

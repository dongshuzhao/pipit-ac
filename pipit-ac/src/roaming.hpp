// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"
#include <tuple>

// One status snapshot. Each confirmed assignment is indexed once, never
// expanded into an AP-by-AP matrix. Keep credentials and even the ordering
// of the private comparison keys out of the result.
class RoamingPreflight {
  struct Owners {
    int first = -1;
    bool multiple = false;
    void add(int device) {
      if (first < 0) first = device;
      else if (device != first) multiple = true;
    }
  };
  struct Group {
    Owners *ssid, *vlan;
    J members = J::array();
  };
  using Service = tuple<string, int, int, int, int, string>;
  map<Service, size_t> services;
  map<string, Owners> names;
  map<pair<string, int>, Owners> networks;
  vector<Group> groups;
  Owners eligible;
  J issues = J::array();
  bool incomplete = false;

public:
  void block(int device, const string &reason, const string &slot = {}) {
    J row = {{"device", device}, {"reason", reason}};
    if (!slot.empty()) row["slot"] = slot;
    issues.push_back(move(row));
    if (reason != "probe" && reason != "no_wlans" && reason != "scheduled_off")
      incomplete = true;
  }
  void add(int device, const string &slot, const J &net) {
    const auto &ssid = net.at("ssid").get_ref<const string &>();
    int vlan = net.at("vlan");
    auto &name = names[ssid], &network = networks[{ssid, vlan}];
    eligible.add(device);
    name.add(device);
    network.add(device);
    Service service{ssid, vlan, net.at("security"), net.at("auth"),
                    net.at("cipher"), net.at("key")};
    auto [it, inserted] = services.emplace(move(service), groups.size());
    if (inserted) groups.push_back({&name, &network});
    groups[it->second].members.push_back({{"device", device}, {"slot", slot}});
  }
  J result() {
    J matches = J::array();
    for (auto &group : groups) {
      auto &rows = group.members;
      // Devices arrive in inventory order. Two radios on one owner can
      // neither form a pair nor explain a mismatch on a different AP.
      if (rows.front().at("device") != rows.back().at("device")) {
        matches.push_back(move(rows));
        continue;
      }
      const char *reason = !eligible.multiple ? "no_peer"
                         : !group.ssid->multiple ? "ssid"
                         : !group.vlan->multiple ? "vlan" : "security";
      for (auto &row : rows) {
        row["reason"] = reason;
        issues.push_back(move(row));
      }
    }
    J out;
    out["state"] = !matches.empty() ? "candidate" : incomplete ? "unknown"
                 : eligible.multiple ? "no_match" : "need_peer";
    out["groups"] = move(matches);
    out["issues"] = move(issues);
    return out;
  }
};

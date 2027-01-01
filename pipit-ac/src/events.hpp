// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "neighbors.hpp"
#include <functional>

// Transport-independent input to the controller. An observation must never
// replace an association to another endpoint.
enum class Evidence { Join, Leave, Sample, Address, MultiLink };
struct StationEvent {
  Evidence kind;
  string addr;
  int radio, network;
  J rssi = nullptr;
  string address = "";
  int codec = 0;
  bool reassociated = false;
  J metrics = nullptr;
  J multiLink = nullptr;
};

struct EventBatch {
  // Outer 51 is a radio RSSI list, distinct from vendor 51. It has
  // neither a WLAN number nor an association or departure operation.
  struct SignalList {
    int radio = 0;
    vector<pair<string, int>> rows;
  };
  vector<SignalList> signals;

  bool radioSignals(const string &v, set<string> &seen) {
    if (v.size() < 5 || !u(v, 0) || u(v, 0) > 31)
      return false;
    const auto count = wide(v, 1);
    if (count > 1000 - seen.size() || v.size() != 5 + 7 * count)
      return false;
    const int radio = u(v, 0);
    for (const auto &list : signals)
      if (list.radio == radio)
        return false;
    SignalList list{radio, {}};
    for (size_t pos = 5; pos < v.size(); pos += 7) {
      const int signal = int8_t(v[pos + 6]);
      if ((u(v, pos) & 1) || v.compare(pos, 6, string(6, 0)) == 0 ||
          signal >= 0 || signal == -128)
        return false;
      string addr = mac(v.substr(pos, 6));
      if (!seen.insert(addr).second)
        return false;
      list.rows.emplace_back(move(addr), signal);
    }
    signals.push_back(move(list));
    return true;
  }

  function<bool(const StationEvent &)> deny;
  unsigned declined = 0;
  vector<StationEvent> events;
  string results, led;
  vector<int> elements;
  int rejected = 0;
  bool sync = false;

  // Type 138 subelement 1 carries a device MAC and a counted peer list.
  // Keep requests distinct from confirmed station ownership.
  bool multiLinkRequest(const string &v, StationEvent &e) {
    if (v.size() < 28)
      return false;
    unsigned count = u(v, 27);
    if (!count || count > 8 || v.size() != 28 + 12 * count)
      return false;
    auto unicast = [&](size_t pos) {
      return !(u(v, pos) & 1) && v.compare(pos, 6, string(6, 0)) != 0;
    };
    if (!unicast(2) || !unicast(21))
      return false;
    J links = J::array();
    set<string> peers;
    set<unsigned> radios;
    for (size_t pos = 28; pos < v.size(); pos += 12) {
      string peer = mac(v.substr(pos + 2, 6));
      if (!unicast(pos + 2) || !peers.insert(peer).second ||
          !radios.insert(u(v, pos)).second)
        return false;
      links.push_back({{"radio", u(v, pos)}, {"wlan", u(v, pos + 1)},
                       {"peer", peer}, {"rssi", int32_t(wide(v, pos + 8))}});
    }
    e.kind = Evidence::MultiLink;
    e.multiLink = {{"mld", mac(v.substr(21, 6))}, {"station", e.addr},
                   {"radio", e.radio}, {"wlan", e.network},
                   {"reassociated", e.reassociated}, {"links", move(links)}};
    events.push_back(move(e));
    return true;
  }

  bool stationRequest(int type, const string &v) {
    if (v.size() < 8)
      return false;
    StationEvent e{type == 3 ? Evidence::Leave : Evidence::Join,
                   mac(v.substr(2, 6)), int(u(v, 0)), int(u(v, 1))};
    e.codec = type;
    if (type == 3) {
      events.push_back(e);
      return true;
    }
    string data, flag;
    int response = type == 138 ? 139 : type == 1 ? 19 : 4;
    if (type == 138) {
      if (v.size() < 17 || wide(v, 13) != v.size() - 17 || u(v, 12) > 1)
        return false;
      e.rssi = int32_t(wide(v, 8));
      e.reassociated = u(v, 12);
      flag = v.substr(12, 1);
      if (v.size() > 17) {
        if (v.size() < 21 || num(v, 19) != v.size() - 21)
          return false;
        if (num(v, 17) == 1)
          return multiLinkRequest(v, e);
        if (num(v, 17) != 0)
          return false;
        data = tlv(1, v.substr(21));
      }
    } else {
      bool plain = v.size() >= 12 && wide(v, 8) == v.size() - 12;
      bool measured =
          type == 2 && v.size() >= 16 && wide(v, 12) == v.size() - 16;
      if (plain == measured)
        return false;
      if (measured)
        e.rssi = int32_t(wide(v, 8));
      data = v.substr(measured ? 16 : 12);
    }
    // Single-link only. A refusal is neither a join nor a departure.
    bool reject = type != 1 && deny(e);
    if (reject) {
      ++declined;
      data.clear();
    }
    string value = v.substr(0, 8) + word(reject ? 37 : 0) + flag + word(data.size()) + data;
    results += tlv(37, word(0x12345678) + be(response) + tlv(response, value));
    // Type 1 is a management-frame exchange. It is not an association.
    if (type != 1 && !reject)
      events.push_back(move(e));
    return true;
  }

  J statistics;
  NeighborReports neighbors;

  // Vendor 84 is a single snapshot. The packed header has no alignment
  // padding. Keep wire IDs separate from configured slots and station state.
  bool apStatistics(const string &v) {
    if (!statistics.is_null() || v.size() < 42)
      return false;
    unsigned radios = u(v, 0), wlans = u(v, 1);
    if (radios > 8 || wlans > 64 || u(v, 2) > 8 ||
        v.size() != 42 + 32 * radios + 28 * wlans)
      return false;
    J snapshot = {{"radios", J::array()}, {"wlans", J::array()},
                  {"associated", wide(v, 14)}, {"failed", wide(v, 18)},
                  {"auth_failed", wide(v, 22)}, {"dhcp_failed", wide(v, 30)}};
    set<unsigned> ids, slots;
    auto percent = [&](size_t pos) {
      return u(v, pos) <= 100 ? J(u(v, pos)) : J(nullptr);
    };
    size_t pos = 42;
    for (unsigned i = 0; i < radios + wlans; ++i) {
      unsigned id = u(v, pos);
      J row = {{"radio", id}, {"retry_pct", percent(pos + 10)},
               {"loss_pct", percent(pos + 11)},
               {"up_kbps", wide(v, pos + 12)},
               {"down_kbps", wide(v, pos + 16)}};
      if (i < radios) {
        if (!ids.insert(id).second)
          return false;
        row["channel"] = u(v, pos + 1);
        row["load_pct"] = percent(pos + 9);
        snapshot["radios"].push_back(move(row));
        pos += 32;
      } else {
        if (!slots.insert(num(v, pos)).second)
          return false;
        row["wlan"] = u(v, pos + 1);
        row["clients"] = num(v, pos + 8);
        snapshot["wlans"].push_back(move(row));
        pos += 28;
      }
    }
    statistics = move(snapshot);
    return true;
  }

  bool report(int type, const string &v) {
    if (type == 1 || type == 2 || type == 3 || type == 138)
      return stationRequest(type, v);
    if (type == 84)
      return apStatistics(v);
    if (type == 31) {
      if (v.size() < 6 || 6 + 6ULL * wide(v, 2) != v.size())
        return false;
      for (size_t i = 6; i < v.size(); i += 6)
        events.push_back({Evidence::Sample, mac(v.substr(i, 6)), int(u(v, 0)),
                          int(u(v, 1)), nullptr, "", 31});
    } else if (type == 82) {
      if (v.size() < 4 || wide(v, 0) > 256 ||
          4 + 38ULL * wide(v, 0) != v.size())
        return false;
      for (size_t i = 4; i < v.size(); i += 38) {
        events.push_back({Evidence::Sample, mac(v.substr(i, 6)),
                          int(u(v, i + 6)), int(u(v, i + 7)), int8_t(v[i + 10]),
                          "", 82});
        events.back().metrics = {{"auth", u(v, i + 8)},
                                 {"cipher", u(v, i + 9)},
                                 {"bandwidth_code", u(v, i + 11)},
                                 {"rate_mbps", num(v, i + 12)},
                                 {"support", wide(v, i + 14)},
                                 {"capabilities", num(v, i + 18)},
                                 {"retry_pct", u(v, i + 20)},
                                 {"loss_pct", u(v, i + 21)},
                                 {"up_kbps", wide(v, i + 22)},
                                 {"down_kbps", wide(v, i + 26)},
                                 {"up_delta_kb", wide(v, i + 30)},
                                 {"down_delta_kb", wide(v, i + 34)}};
      }
    } else if (type == 77) {
      if (v.size() < 4 || wide(v, 0) > (v.size() - 4) / 11)
        return false;
      size_t i = 4;
      vector<StationEvent> ips;
      for (unsigned n = wide(v, 0); n; --n) {
        if (i + 7 > v.size())
          return false;
        int family = u(v, i + 6);
        size_t size = family == 1 ? 4 : family == 2 ? 16 : 0;
        char buf[INET6_ADDRSTRLEN];
        if (!size || i + 7 + size > v.size() ||
            !inet_ntop(family == 1 ? AF_INET : AF_INET6, v.data() + i + 7, buf,
                       sizeof buf))
          return false;
        ips.push_back(
            {Evidence::Address, mac(v.substr(i, 6)), 0, 0, nullptr, buf, 77});
        i += 7 + size;
      }
      if (i != v.size())
        return false;
      events.insert(events.end(), ips.begin(), ips.end());
    }
    return true;
  }

  EventBatch(const string &m, function<bool(const StationEvent &)> blocked,
             const NeighborReports::SourceCheck &check = {}) : deny(move(blocked)) {
    const auto type = wide(m, 8);
    if (type != 9 && type != 13) return;
    bool invalidSignals = false;
    set<string> seenSignals;
    for (auto &[k, b] : fields(m, 16)) {
      if (k == 51 && type == 9) {
        // Never apply part of a malformed or ambiguous set of lists.
        if (!invalidSignals && !radioSignals(b, seenSignals)) {
          ++rejected;
          signals.clear();
          invalidSignals = true;
        }
        continue;
      }
      if (k != 37 || b.size() < 10)
        continue;
      int p = num(b, 6);
      if (wide(b, 4) == 65 && type == 9)
        sync = true;
      if (wide(b, 0) != 0x12345678)
        continue;
      if (num(b, 8) != b.size() - 10) {
        ++rejected;
        continue;
      }
      elements.push_back(p);
      string v = b.substr(10);
      // Only the zero-reserved AP event envelope is evidenced for 88/93.
      // Echoes, other wrappers and AC-originated 89 remain counts only.
      if (p == 88 || p == 93) {
        if (type == 9 && num(b, 4) == 0 && !neighbors.read(p, v, check))
          ++rejected;
        continue;
      }
      if (p == 56 && v.size() == 4)
        led = wide(v, 0) ? "on" : "off";
      if ((type == 9 || p == 31 || p == 77 || p == 82 || p == 84) &&
          !report(p, v))
        ++rejected;
    }
  }
  string reply(int seq, bool modern) const {
    string extra =
        sync && modern ? tlv(37, string(6, 0) + tlv(133, byte1(1))) : "";
    return msg(10, seq, extra + tlv(33, word(0)) + results);
  }
};
